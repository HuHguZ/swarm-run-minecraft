'use strict'
// Работа ночью: что можно делать в темноте и один шаг такой работы.
import { OW_HEAR, DEEP_Y } from './flags'
import { call } from './rpc'
import { manualControl, strategyInterrupted, state, sit, died, known, lavaSourceKnown, knownWater, setHeardLava,
  setStage } from './state'
import { log } from './log'
import { have, y, dim, LOGS, COBBLE, RAW, FOOD, PICK_STONE, PICK_IRON, portalFar, portalBuckets, shieldOn, lighter } from './queries'
import { sense, refresh, readMemory } from './observe'
import { READY, netherFoodNeed, near3, lavaApproachSeconds, stageRun, foodReturnOffer } from './stages/table'
import { act } from './act'
import { leaveWater, awayFromWater, waitDugOut, MOB_BLOCKED, CAVE_FOES, waterNear } from './danger'
import { spares, smeltAll, torches, ensurePreNetherKit, lumber } from './kit'
import { toSurface } from './underground'
import { spendIron } from './gear'
import { cook } from './food'
import { castForKit, kitWaterHere } from './portal-kit'
import { structureValue } from './scout'
import { approachCastLava } from './deep-cast'
import { enterNether } from './nether-trip'
import { intelligence } from './strategy-bridge'
import * as path from 'path'
import * as gameClock from '../src/game-clock'
const nightWorkEnabled = process.env.ND_NIGHT_WORK !== '0'
const nightWorkSafe = process.env.ND_NIGHT_WORK_SAFE !== '0'
const nightWorkSafety = nightWorkSafe ? require('../src/night-work') : null
const nightWorkFailures = new Map()
const nightRelocated = new Set<string>()
// W4-4a: кэш слуха лавы в ночной работе — не звать portal cast listen:16 50× на одной клетке.
let lastNightListen: { x: number; y: number; z: number; t: number; sound: any } | null = null
let nightWorkFoes = ''
let nightWorkLavaView = ''
const nightWorkCastCause = () => JSON.stringify([known.lava, nightWorkLavaView])
const nightWorkItems = re => JSON.stringify(Object.entries(state.inventory || {}).filter(([k]) => re.test(k)).sort())
// W153 P2: реальный maxFallHp вместо жёсткого 0. Ночной спуск в открытую пещеру стопорился на
// «прыжок стоит N хп из 0» (W152: все четыре направления лестницы отказали, deadEnd → простой → смерть).
// Платим только то, что оставляет хп не ниже резерва падения; unsafe-посадки (лава/вода/мобы у
// приземления/«дна не видно»/резерв) уже отсекает judgeDrop — тот же гейт, что у лестницы и колодца
// (fallReserve = cfg.lowHealth + 1 = 9 при lowHealth 8). Это цена и риск от состояния, а не отказ.
const FALL_RESERVE = 9
const nightFallHp = () => Math.max(0, Math.round(state.health ?? 20) - FALL_RESERVE)
// W153 P2: лесенка вниз с потреблением ledge-подсказки отказа. В W152 все четыре направления
// лестницы отказали «под ступенькой пусто (грань постановки не видна)» при maxFallHp=0 — мёртвый
// текст, deadEnd → простой → смерть. Здесь тот же отказ превращается в действие: колодец (твёрдый
// пол подо мной), лесенка с другой стороны (опора есть), подмостка камнем (stone_like); прыжок,
// который по карману, оплачивается maxFallHp — unsafe-посадку (лава/мобы/глубина/резерв) отсекает
// judgeDrop. Подсказки уже посчитаны stair-steps ledgeReport, а не угадываются вслепую.
async function nightDownStairs (direction, depth) {
  const budget = nightFallHp()
  const base = { mode: 'stairs', direction, depth, torchEvery: have('torch') ? 8 : 0, timeoutSeconds: 120, maxFallHp: budget }
  const r = await act('dig_down', base)
  const ledge = r?.detail?.ledge
  // W158: dig_down returns status:'done' WITH detail.stopped & detail.ledge! Checking r?.status === 'done'
  // previously made all ledge.shaft / ledge.other / ledge.mine fallbacks 100% dead code.
  if (!ledge || !r?.detail?.stopped || died || strategyInterrupted) return r
  if (ledge.shaft) return act('dig_down', { mode: 'shaft', depth, maxFallHp: budget, torchEvery: have('torch') ? 8 : 0, timeoutSeconds: 120 })
  if (ledge.other) return act('dig_down', { ...base, direction: ledge.other })
  const need = Number(ledge.mine) || 0
  if (need > 0 && have(COBBLE) + have('dirt') + have('gravel') < need) {
    await act('mine', { block: 'stone_like', count: Math.min(need, 16), radius: 6, torchEvery: have('torch') ? 8 : 0, timeoutSeconds: 60 })
    await refresh(); await sense()
    return act('dig_down', base)
  }
  return r
}
// Повтор оценивает тот же открытый проём, а не стены, которые сами поставили после отказа.
function nightWorkMouthDependency (r) {
  const seconds = r.seconds, hp = state.health, night = sit.night, fight = sit.fight
  const env = { ...r.view, hp, night, fight }
  const filler = (require('../src/build') as typeof import('../src/build')).FILLER
  const blocks = Object.entries(state.inventory || {}).reduce((n, [name, count]) =>
    n + (filler.includes(name) && !/^(sand|gravel)$/.test(name) ? Number(count) : 0), 0)
  const open = nightWorkSafety.price(env, seconds)
  const shut = { ...env, walls: 4, roof: true, sealed: false }
  const closed = r.corridor && blocks >= 2 ? r.closeSeconds + nightWorkSafety.price(shut, r.closeSeconds) : Infinity
  const stay = process.env.ND_NIGHT_STEP_MARGINAL === '1' && env.floor && r.standing?.floor
    ? nightWorkSafety.price({ ...r.standing, hp, night }, seconds) : 0
  const background = nightWorkSafety.price({ ...(closed < open ? shut : env), fight: null }, closed < open ? r.closeSeconds : seconds)
  const extra = Math.max(0, Math.min(open, closed) - Math.min(stay, background))
  const distance = Math.abs(r.target.x - r.from.x) + Math.abs(r.target.y - r.from.y) + Math.abs(r.target.z - r.from.z)
  // Новая возможность осветить проём и фактический местный свет допускают пробу.
  // Расход булыжника, еда, своя закладка и лечение без изменения допустимости — нет.
  return JSON.stringify([extra <= seconds, have('torch') > 0,
    Number(sit.work?.block) > distance, !sit.night && Number(sit.work?.sky) > distance + 7])
}
function nightWorkDependency (why, need, mouth = null) {
  if (process.env.ND_NIGHT_FAIL_KEY === '1' && mouth?.view && /NIGHT_RISK/.test(why)) return nightWorkMouthDependency(mouth)
  const materials = () => nightWorkItems(/^(torch|coal|charcoal|cobblestone|cobbled_deepslate|dirt|netherrack|stick)$|_log$|_planks$/)
  // ND_NIGHT_FAIL_KEY=1 (Codex D 21.10): ключ отказа без точных координат мобов — их дрейф снимал отказ, тот же шаг снова за 178 с.
  if (process.env.ND_NIGHT_FAIL_KEY !== '1') {
    if (/NIGHT_RISK|закрыться на месте|факел/.test(why)) return JSON.stringify([sit.work, state.health, state.food, nightWorkFoes, sit.fight?.order, materials()])
  // Положение далёкого моба не исправляет основание коробки и не добавляет опору для блока.
  // W22 (w21-l2-ow slot-4): spending 1 cobble during a failed box attempt does not fix unclosable cell geometry;
  // only gaining blocks from 0 -> >0 or changing sit.work geometry makes cover retryable.
  } else if (/закрыться на месте/.test(why)) return JSON.stringify([sit.work,
    have(/^(cobblestone|cobbled_deepslate|dirt|netherrack|andesite|diorite|granite|tuff|stone|deepslate)$|_planks$/) > 0])
  else if (/NIGHT_RISK|факел/.test(why)) {
    // Горизонты native tunnel/stairs: движение врага меняет решение, когда меняет допустимость работы,
    // а не при каждом новом subpixel dist/order. sealed убирает prior, оставляя видимый боевой риск.
    const combat = [2, 3.25].map(seconds => nightWorkSafety?.price({ ...sit.work, sealed: true,
      hp: state.health, night: sit.night, fight: sit.fight }, seconds) > seconds)
    return JSON.stringify([sit.work, state.health, state.food, combat, materials()])
  }
  if (/здоров|хп|NO_FOOD/.test(why)) return JSON.stringify([state.health, state.food, nightWorkItems(FOOD), nightWorkItems(RAW)])
  if (MOB_BLOCKED.test(why) || /CAST_UNSAFE|моб|враг|скелет|зомби|creeper|skeleton|zombie|spider/.test(why)) return nightWorkFoes
  if (/кирк|инструмент|нечем копать/.test(why)) return nightWorkItems(/_pickaxe$|_log$|_planks$|^stick$|^crafting_table$/)
  if (need?.what) return JSON.stringify([need.what, have(need.what)])
  return ''
}
function nightWorkBlocked (id, cause) {
  const f = nightWorkFailures.get(id)
  if (!f || f.cause !== cause || f.dependency !== nightWorkDependency(f.why, f.need, f.mouth) || !state.pos) return false
  // W17C (w17b-l2-ow slot-1): a local 1-step stall ("не смог шагнуть") is specific to the exact cell,
  // not an 8-block cube — descending 2 blocks (e.g. y=60 -> y=58 on Night 2) must clear stale step refusals.
  if (/не смог шагнуть/.test(String(f.why || ''))) {
    return ['x', 'y', 'z'].every(axis => Math.floor(state.pos[axis]) === Math.floor(f.at[axis]))
  }
  return process.env.ND_NIGHT_FAIL_KEY === '1' && f.mouth
    ? ['x', 'y', 'z'].every(axis => Math.floor(state.pos[axis]) === f.mouth.from[axis])
    : Math.hypot(state.pos.x - f.at.x, state.pos.y - f.at.y, state.pos.z - f.at.z) < 8
}
// W147 (wiring #1: гейт ((foes>0)||hp≤8)&&pickaxe не открывался — все unclosable-боксы шли при
// hp 10-20 без врагов; 8/9 боксов были на др. вызовах loop/night.ts, где релок вместо копки).
// Общий хелпер для ВСЕХ box-вызовов: «клетка не закрывается целыми стенами» — геометрия, повтор
// коробки не помогает; ночью вместо повтора копаю вниз (нора с крышей: shelter enter depth 2).
// Гейт смягчён: кирка + не в воде, без привязки к врагам/хп. unclosable логируется всегда отдельной строкой.
async function boxOrDigDown (bx, why = 'cover') {
  const unclosable = /клетка не закрывается целыми стенами/.test(String(bx?.detail?.stopped || bx?.detail?.why || ''))
  if (!unclosable) return bx
  log(`${why}: unclosable — клетка не закрывается целыми стенами, повтор коробки не помогает`)
  // W190 (w189-l3/slot-3@53.1m Zombie y=9): при unclosable в открытой пещере с живым врагом и hp<=14
  // нельзя стоять и копать 2-блоковую яму вниз (shelter enter прервался по TACTICAL, hp 11→5 → смерть):
  // сразу рвём дистанцию через flee(15)! При foes===0 или полном хп сохраняем W147/W154 нору вниз.
  if (!died && !sit.inWater && (sit.foes ?? 0) > 0 && (state.health ?? 20) <= 14) {
    log(`${why}: unclosable при хп ${Math.round(state.health ?? 0)} и врагах (${sit.foes}) — не копаю яму под ударами, разрываю дистанцию (flee)`)
    await act('flee', { timeoutSeconds: 15 })
    return bx
  }
  if (!died && !sit.inWater && have(/_pickaxe$/) > 0) {
    // W154 (#7, W153 Drowned r1/s3: нора под затопленной клеткой → «нора залита водой», потолок не ставлю,
    // хп 2 → 0): не выбираю затопленную нору — видимая вода рядом означает, что копка вниз зальёт нору
    // (утопление). Вместо копки в воду остаюсь в коробке.
    if (await waterNear(5)) {
      log(`${why}: вода видна рядом — нору вниз не копаю (затопленная нора = утопление), остаюсь в коробке`)
      return bx
    }
    log(`${why}: вместо повтора коробки копаю вниз (нора с крышей, shelter enter)`)
    // Копка вниз — SIDE-EFFECT (бот уходит в нору с крышей); возврат прежний bx, чтобы маркер
    // «не удалось закрыться» сохранился и cover остался в blacklist (не повторяется), а шаг-движок
    // не счёл потраченный блок прогрессом и не оборвал остальные работы (gravel/tunnel).
    await act('shelter', { mode: 'enter', depth: 2, torch: false })
  }
  return bx
}
// M: all alternatives are priced to a portal, not to one cheap digging action.
const nightKitRoute = () => process.env.ND_NIGHT_KIT_ROUTE === '1' && nightWorkSafe &&
  !known.portal && have(/bucket$/) >= portalBuckets() && !!lighter()
const nightKitPoint = q => !!q && ['x', 'y', 'z'].every(k => Number.isFinite(q[k]))
const nightKitCastHere = () => !nightKitRoute() || nightKitPoint(known.lava) &&
  ((nightWorkLavaView !== '' && nightWorkLavaView !== '[]' && near3(known.lava, 12)) ||
    y() >= known.lava.y + 1 && near3(known.lava, 4))
function nightKitTravel (from, q) {
  if (!nightKitPoint(q)) return Infinity
  return Math.abs(q.y - 2 - from.y) * 3.25 +
    (Math.max(0, Math.abs(q.x - from.x) - 2) + Math.max(0, Math.abs(q.z - from.z) - 2)) * 2
}
function nightKitPrices () {
  const t = Number.isFinite(sit.tod) ? sit.tod : null
  // Unknown phase is charged as a whole night, never assumed to be dawn.
  const dawn = !sit.night && !sit.dusk ? 0 : t === null ? 600 : t < 23460 ? (23460 - t) / 20 : 0
  const death = (Number(process.env.ND_DEATH_COST_MIN) || 60) * 60
  // Exposed cast, not imaginary cover: castOne removes a low shelter roof.
  const cast = (q, eta) => 120 + ((q.y ?? 64) >= 0 ? Math.max(0, Math.min(120, dawn - eta)) * .07 / 60 * death : 0)
  // shortcut: search priors 60 s each are hypotheses; paired kit scenes must measure them.
  const deep = from => Math.max(0, from.y - DEEP_Y) * 3.25 + 60 + 120
  const lava = (from, elapsed = 0) => {
    const eta = nightKitCastHere() && from === state.pos ? 0 : nightKitTravel(from, known.lava) + 3 * 3.25
    return eta + (nightKitPoint(known.lava) ? cast(known.lava, elapsed + eta) : Infinity)
  }
  let water = Infinity
  if (nightKitPoint(knownWater)) {
    const eta = nightKitTravel(state.pos, knownWater) + 12
    const shore = { x: knownWater.x, y: knownWater.y - 2, z: knownWater.z }
    water = eta + Math.min(lava(shore, eta), deep(shore))
  }
  return { water, lava: lava(state.pos), deep: (have('water_bucket') ? 0 : 60) + deep(state.pos) }
}
async function nightKitPath (q, water = false) {
  const p = state.pos
  const dx = Math.floor(q.x) - Math.floor(p.x), dz = Math.floor(q.z) - Math.floor(p.z)
  // Stay beside the remembered fluid, not directly beneath it. Only the final lava view rises to the bank.
  const goalY = Math.floor(q.y) + (!water && Math.max(Math.abs(dx), Math.abs(dz)) <= 2 ? 1 : -2)
  const dy = goalY - Math.floor(p.y)
  const remaining = Math.max(Math.abs(dx), Math.abs(dz)) - 2
  const direction = Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? 'east' : 'west') : (dz > 0 ? 'south' : 'north')
  if (dy > 0) {
    const r = await act('tunnel', { direction: 'up', length: Math.min(8, dy), toY: goalY, timeoutSeconds: 90 })
    if (r.status === 'interrupted' || died || strategyInterrupted || remaining <= 0 ||
        !/вода|water/.test(String(r.detail?.stopped || ''))) return r
    log('ночной набор: над колонкой вода — сначала сухой штрек к кромке')
  }
  if (dy < -2) return act('dig_down', { mode: 'stairs', direction, depth: Math.min(8, -dy), maxFallHp: nightFallHp(), torchEvery: have('torch') ? 8 : 0, timeoutSeconds: 90 })
  if (remaining <= 0) return { detail: { stopped: 'берег рядом, источник пока недоступен' } }
  return act('tunnel', { direction, length: Math.min(8, remaining), torchEvery: have('torch') ? 8 : 0, timeoutSeconds: 90 })
}
// dawn (ND_OW_DAWN_DAY=1): днём подземный подход ночного набора (ND_NIGHT_KIT_ROUTE) не держит ночной режим — вода/литьё идут
// дневными этапами. D0-07 21.10: набор к 11 мин, затем 29 мин «ночной работы» (и весь день) — штрек 16 на север ↔ к воде 8+8 на юг.
function nightWorkHere (dawn = false) {
  const need = 3 * Math.max(0, portalBuckets() - have(/bucket$/)) + (lighter() ? 0 : 1)
  const raw = Math.max(0, need - have('iron_ingot'))
  // 300 тиков на доску, 200 на слиток; две доски оставляет существующий smeltAll.
  const planks = have(/^(?!crimson_|warped_).*_planks$/) + 4 * have(/^(?!(?:stripped_)?(?:crimson|warped)_).*_log$/) - (have('crafting_table') ? 0 : 4) - 2
  const heat = 8 * have(/^(coal|charcoal)$/) + 100 * have('lava_bucket') + Math.max(0, planks) * 1.5
  const carriedKit = process.env.ND_IRON_FINISH_HERE === '1' && !known.portal && need > 0 &&
    have('iron_ingot') + have('raw_iron') >= need && (lighter() || have('flint') || have('gravel')) &&
    (have('crafting_table') || have(/_planks$/) + 4 * have(LOGS) >= 4) &&
    (!raw || heat >= raw && (have('furnace') || have(COBBLE) >= 8))
  if (nightWorkEnabled && !sit.surface && nightKitRoute() && !(dawn && process.env.ND_OW_DAWN_DAY === '1')) {
    const price = nightKitPrices(), id = have('water_bucket') ? 'lava-path' : 'water'
    const q = have('water_bucket') ? known.lava : knownWater
    if (nightKitPoint(q) && price[have('water_bucket') ? 'lava' : 'water'] < price.deep &&
        !nightWorkBlocked(id, JSON.stringify(q))) return true
  }
  return nightWorkEnabled && !sit.surface && ((known.portal && READY.nether() && near3(known.portal, 12)) ||
    (!known.portal && have('water_bucket') && READY.cast() && near3(known.lava, 12) &&
      !nightWorkBlocked('cast', nightWorkCastCause())) || carriedKit)
}
async function nightWorkPath (q) {
  const dx = q.x - state.pos.x, dz = q.z - state.pos.z, dy = q.y + 1 - y()
  const direction = Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? 'east' : 'west') : (dz > 0 ? 'south' : 'north')
  if (dy < -2) return act('dig_down', { mode: 'stairs', direction, depth: Math.min(8, Math.ceil(-dy)), maxFallHp: nightFallHp(), torchEvery: have('torch') ? 8 : 0, timeoutSeconds: 90 })
  if (dy > Math.max(2, Math.hypot(dx, dz))) return act('tunnel', { direction: 'up', length: Math.min(8, Math.ceil(dy)), timeoutSeconds: 90 })
  return act('tunnel', { direction, length: Math.min(8, Math.max(1, Math.ceil(Math.hypot(dx, dz) - 2))), torchEvery: have('torch') ? 8 : 0, timeoutSeconds: 90 })
}
// A failed inlet keeps its approach cost when another job walks away and back.
// Only its observed target, side and height matter; cobble/HP drift changes no face.
const nightWaterRoutes = new Map<string, string>()
function nightWaterRouteKey () {
  if (!knownWater || !state.pos) return null
  const dx = state.pos.x - knownWater.x, dz = state.pos.z - knownWater.z
  const side = Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? 'east' : 'west') : (dz > 0 ? 'south' : 'north')
  return JSON.stringify([knownWater, side, Math.floor(state.pos.y)])
}
async function nightWorkWater () {
  if (process.env.ND_NIGHT_WATER_ROUTE_MEMORY !== '1') return nightWorkWaterBody()
  const key = nightWaterRouteKey(), blocked = key && nightWaterRoutes.get(key)
  if (blocked) {
    // A newly reachable source or acquired full bucket always wins over memory.
    const r = await act('bucket', { fluid: 'water', radius: 4, walk: false })
    if (r.status === 'interrupted' || died || strategyInterrupted || have('water_bucket')) return r
    return { status: 'done', detail: { stopped: blocked } }
  }
  const r = await nightWorkWaterBody()
  const why = String(r?.detail?.stopped || ''), learned = nightWaterRouteKey()
  if (learned && r?.status !== 'interrupted' && !died && !strategyInterrupted &&
      /нет видимой грани для затычки/.test(why)) nightWaterRoutes.set(learned, why)
  return r
}
async function nightWorkWaterBody () {
  const r = await act('bucket', { fluid: 'water', radius: 4, walk: false,
    ...(nightKitRoute() && nightKitPoint(knownWater) ? { nightKitWater: knownWater } : {}) })
  if (r.status === 'interrupted' || died || strategyInterrupted || have('water_bucket')) return r
  if (nightKitRoute() && nightKitPoint(knownWater)) {
    // A wall can be too far from the source while one more dry step remains useful.
    if (Math.max(Math.abs(knownWater.x - state.pos.x), Math.abs(knownWater.z - state.pos.z)) > 2 || !near3(knownWater, 4)) return nightKitPath(knownWater, true)
    return r // at the bank a refused intake needs a changed cause
  }
  if (knownWater && !near3(knownWater, 4)) return nightWorkPath(knownWater)
  if (OW_HEAR) {
    const h = await act('portal', { mode: 'cast', listen: 16, fluid: 'water', timeoutSeconds: 30 })
    if (h.status === 'interrupted' || died || strategyInterrupted) return h
    const sound = h.detail?.heard?.[0]
    if (sound) {
      const vertical = Math.abs(sound.height || 0) > (sound.flat || 0)
      return act('tunnel', { direction: vertical ? (sound.height > 0 ? 'up' : 'down') : sound.dir,
        length: Math.max(1, Math.min(8, vertical ? Math.abs(sound.height) : (sound.flat || 0) + 3)), torchEvery: have('torch') ? 8 : 0, timeoutSeconds: 90 })
    }
  }
  return r
}
// Отказ «хп N и еды нет — сначала еда» (act) и смерть внутри ночной работы раньше вылетали из главного цикла — кампания
// падала («прогон упал», gr0/gr1-fp1-s14-2-kit 16.10, nw1-s16-1 C8). Здесь — как у шагов маршрута: еда, затем новый выбор.
async function nightWorkStep () {
  try { return await nightWorkStepInner() } catch (e) {
    if (e.stopCampaign || manualControl || e.strategyInterrupted) throw e
    log(`ночная работа прервана: ${e.message}`)
    if (/сначала еда/.test(e.message) && !died) {
      try { await stageRun('food')() } catch (e2) { if (e2.stopCampaign || manualControl) throw e2; log(`еда ночью: ${e2.message}`) }
    }
    return { progress: false }
  }
}
async function nightWorkStepInner () {
  if (!nightWorkEnabled || died || dim() !== 'overworld' || !state.pos) return null
  if (sit.inWater) { await leaveWater(); return { progress: false } }
  if (sit.buried && typeof waitDugOut === 'function') { await waitDugOut(); return { progress: false } }
  const jobs = []
  const stationaryPrice = process.env.ND_OW_NIGHT_STATIONARY_PRICE === '1' && nightWorkSafe
  const stationary = /^(torches|eat|pick|craft|cook|smelt|flint)$/
  const observed = await intelligence.environment.observe()
  const add = (id, seconds, strategy, cause, run, later = 0) => {
    const risk = strategy ? intelligence.registry.get(strategy).estimateRisk(observed) : 0
    const guarded = /^(down:|tunnel:|sound$|lava-path$|water$)/.test(id)
    const extra = nightWorkSafe && !guarded &&
      (!/^(cover|light|torches|eat|pick|craft|cook|smelt|flint)$/.test(id) || stationaryPrice && stationary.test(id))
      ? nightWorkSafety.price({ ...sit.work, hp: state.health, night: sit.night, fight: sit.fight }, seconds) : 0
    jobs.push({ id, seconds, extra, price: seconds + later + (nightWorkSafe ? extra : risk * (Number(process.env.ND_DEATH_COST_MIN) || 60) * 60), cause, run })
  }
  // Ад ещё что-то должен (как EnterNether графа): жемчуг или стержни на очи. Иначе ночной вход — пинг-понг с LeaveNether графа
  // (поток end sr27, sn-A слот 18: ×6 за минуту, смерть у портала).
  const eyesNeed = Math.max(1, Math.min(12, Number(process.env.ND_EYES_NEED) || 12))
  const netherOwes = have('ender_pearl') + have('ender_eye') < eyesNeed || 2 * have('blaze_rod') + have('blaze_powder') + have('ender_eye') < eyesNeed
  const foodOffer = known.foodReturnSeconds && netherOwes ? foodReturnOffer() : null
  if (foodOffer?.repeat > 0) add('food-supply', foodOffer.forage, 'FindFood',
    () => JSON.stringify([state.pos, known.foodReturnSeconds, state.food]), () => stageRun('food')())
  // W203 (w202-l3/s1@94..96m): at night deep underground (y=12, >=16 bl. below a distant surface portal y>=50),
  // NEVER schedule night `enter` (climbing 52 bl. through flooded dark caves into night surface mobs -> LOW_HP death)!
  const deepBelowNightSurfacePortal = !!sit.night && !sit.surface && !!known.portal &&
    (known.portal.y ?? 64) >= 50 && (known.portal.y ?? 64) - y() >= 16 && portalFar() > 24
  if (known.portal && netherOwes && READY.nether() && portalFar() < 96 && !deepBelowNightSurfacePortal) {
    const cause = () => JSON.stringify([known.portal, state.dimension])
    // W121/s17: из ночного укрытия можно сближаться с глубокой рамой лестницей, не выходя на поверхность.
    const depth = y() - known.portal.y - 1
    if (sit.night && !sit.surface && depth > 2 && nightWorkFailures.get('enter')?.why?.startsWith('NIGHT_RISK') &&
        nightWorkBlocked('enter', cause()) && have(PICK_STONE)) {
      add('down:portal', Math.min(8, depth) * 3.25, 'EnterNether', cause, () => nightWorkPath(known.portal))
    }
    add('enter', portalFar() / 2.5 + Math.abs((known.portal.y ?? y()) - y()) * 2.5 + 10, null, cause, async () => {
      if (typeof ensurePreNetherKit === 'function') await ensurePreNetherKit()
      if (died || strategyInterrupted) return { status: 'interrupted' }
      const entry = await enterNether(true)
      if (entry?.detail?.nightFarPortal && !died && !strategyInterrupted) {
        return { detail: { stopped: 'NIGHT_RISK: ночной подход к порталу' } }
      }
      if (entry?.detail?.pingPongBlocked && !died && !strategyInterrupted) {
        return { detail: have(FOOD) || have(RAW) ? {} : { stopped: 'NO_FOOD: после возврата нужен провиант' } }
      }
      return entry
    }, foodOffer?.repeat || 0)
  }
  const castJob = () => add('cast', 120, 'LavaPoolPortal',
    nightWorkCastCause, async () => {
      // The caster opens visible windows, resumes its own frame and validates reachable sources.
      const r = await castForKit({ mode: 'cast', windows: true, maxDig: 64, keep: 8, radius: 12, timeoutSeconds: 540 })
      if (r.status !== 'interrupted' && !died && !strategyInterrupted) await readMemory()
      return r
    })
  if (!known.portal && have('water_bucket') && READY.cast() && near3(known.lava, 12) && nightKitCastHere() && (!sit.surface || lavaSourceKnown)) castJob()
  if (!sit.surface) {
    setStage('nightWork')
    const o = await act('observe', { radius: 32 })
    if (o.status === 'interrupted' || died || strategyInterrupted) return { progress: false }
    nightWorkFoes = JSON.stringify((o.detail?.entities || []).filter(e => CAVE_FOES.test(e.name)).map(e => [e.id, e.name, e.pos]).sort())
    const blocks = o.detail?.blocks || []
    nightWorkLavaView = JSON.stringify(blocks.filter(b => b.name === 'lava').map(b => [b.nearest, b.count]))
    const kit = have(/bucket$/) >= portalBuckets() && lighter()
    const ironNeed = !known.portal ? 3 * Math.max(0, portalBuckets() - have(/bucket$/)) + (lighter() ? 0 : 1)
      : (!have(PICK_IRON) ? 3 : 0) + (!shieldOn() ? 1 : 0)
    const fuel = () => nightWorkItems(/^(coal|charcoal|lava_bucket)$|_log$|_planks$|^stick$/)
    if (nightWorkSafe) {
      const w = sit.work || {}, dark = !(Number(w.block) > 0 || !sit.night && Number(w.sky) > 7)
      // W17: in a dry dug 1x2 corridor (walls>=3, roof, 0 foes, hp>=16) with no stationary smelt/craft/cook/heal pending,
      // skip building a box that the very next down/tunnel step would immediately break!
      const hasStationary = (state.health ?? 20) < 20 || have(RAW) > 0 || (have('iron_ingot') < ironNeed && have('raw_iron') > 0) ||
        (!kit && (have('iron_ingot') >= 3 && have(/bucket$/) < portalBuckets() || !lighter() && have('flint') && have('iron_ingot'))) ||
        (known.portal && ironNeed > 0 && have('iron_ingot') >= ironNeed) ||
        (!lighter() && !have('flint') && have('gravel') > 0)
      const alreadyCorridor = (w.walls ?? 0) >= 3 && w.roof === true && !sit.foes && !hasStationary && (state.health ?? 20) >= 16
      if (!w.sealed && (dark || sit.foes) && !alreadyCorridor) add('cover', w.coverSeconds || 3, null,
        () => JSON.stringify(w), async () => {
          const bx = await act('shelter', { mode: 'box' })
          // W146→W147 (R2/s4 box ×4 «клетка не закрывается»): общий хелпер boxOrDigDown —
          // unclosable → копать вниз (нора с крышей), гейт смягчён (не привязан к врагам/хп).
          return boxOrDigDown(bx, 'cover')
        })
      const needPick = have('iron_ingot') + have('raw_iron') >= 3 || (process.env.ND_OW_TORCH_MATERIALS === '1' && have('stone_pickaxe') === 1)
      const saveSticksForPick = needPick && !have(PICK_IRON) && !have(LOGS) && have(/_planks$/) < 2 && have('stick') <= 2
      if (dark && !have('torch') && have(/^(coal|charcoal)$/) >= 2 && !saveSticksForPick) add('torches', 1.6, null,
        () => nightWorkItems(/^(coal|charcoal|stick|torch)$|_planks$|_log$/), () => torches())
      if (dark && have('torch')) add('light', .8, null, () => JSON.stringify(w) + have('torch'),
        () => act('shelter', { mode: 'light' }))
    }
    if ((state.food ?? 20) < 20 && (have(FOOD) || have(RAW))) add('eat', 1.6, null,
      () => JSON.stringify([state.food, nightWorkItems(FOOD), nightWorkItems(RAW)]), () => act('eat'))
    if ((state.health ?? 20) < 20 && (state.food ?? 20) >= 18) add('heal', 40, null,
      () => JSON.stringify([state.health, state.food]), () => nightWorkSafe ? act('wait', { seconds: 5 })
        : act('refuge', { minHp: 20, maxSeconds: 60, stayIn: true, why: 'ночная работа: регенерация' }))
    if (have(RAW)) add('cook', 10 * have(RAW), null, () => nightWorkItems(RAW) + fuel() + have('furnace') + have(COBBLE),
      () => cook({ reserveHunger: netherFoodNeed() * 6 }))
    if (have('iron_ingot') < ironNeed && have('raw_iron')) add('smelt', 10 * Math.min(have('raw_iron'), ironNeed - have('iron_ingot')), null,
      () => JSON.stringify([ironNeed, have('raw_iron'), have('iron_ingot'), fuel(), have('furnace'), have(COBBLE),
        have('crafting_table'), have('wooden_pickaxe') && have(PICK_STONE) ? 1 : 0]),
      () => smeltAll('raw_iron', 'iron_ingot', { max: ironNeed - have('iron_ingot'), fetchCoal: false }))
    if ((!kit && (have('iron_ingot') >= 3 && have(/bucket$/) < portalBuckets() || !lighter() && have('flint') && have('iron_ingot'))) ||
        (known.portal && ironNeed && have('iron_ingot') >= ironNeed)) add('craft', 20, null,
      () => nightWorkItems(/^(iron_ingot|iron_nugget|iron_block|flint|stick|crafting_table|shield)$|bucket$|_pickaxe$|_log$|_planks$/), () => spendIron())
    // W17C (w17b-l2-ow slot-3): stable cause 'flint' prevents gravel 1->0->1 ping-pong (flint_grind abort <-> mine gravel x12 / 6 min).
    if (!lighter() && !have('flint') && have('gravel')) add('flint', 20, null, () => 'flint',
      () => act('flint_grind', { max: 40, timeoutSeconds: 90 }))
    const wantOre = have('raw_iron') + have('iron_ingot') < ironNeed
    const wantCoal = have(/^(coal|charcoal)$/) < 2 && (wantOre || have('raw_iron') || have(RAW))
    const wantGravel = !lighter() && !have('flint') && !have('gravel')
    // W195 (w194-l3/s2@15.4m Zombie after fight + refuge:NO_FOOD at y=80, hp=5, 0 food, sealed box):
    // at night on shallow ground (y>=45, hp<=8) or anywhere with foes nearby (hp<=12) while carrying 0 food,
    // NEVER open the night shelter for non-survival foraging/mining (gravel, ore, water, lava-path, down, tunnel)!
    const noFoodInBag = !have(FOOD) && !have(RAW)
    const lowHpNoFoodNight = dim() === 'overworld' && sit.night && noFoodInBag &&
      ((y() >= 45 && (state.health ?? 20) <= 8) || ((sit.foes ?? 0) > 0 && (state.health ?? 20) <= 12))
    const ledger: any = await call('mine_seen', { limit: 40 })
    for (const p of ledger.detail?.spots || []) {
      if (lowHpNoFoodNight || (p.fromMe ?? Infinity) > 24 || !(wantOre && /^(deepslate_)?iron_ore$/.test(p.name) || wantCoal && /^(deepslate_)?coal_ore$/.test(p.name))) continue
      add(`ore:${p.name}:${JSON.stringify(p.at)}`, 10, 'MineIron', () => JSON.stringify(p.at),
        () => nightWorkSafe && !near3(p.at, 3) ? nightWorkPath(p.at) : act('mine_seen', { at: p.at, timeoutSeconds: 90 }))
    }
    // W22 (w21-l2-ow slot-3): remember unreachable gravel spots across 8-block water/tunnel swings so nightWork
    // does not ping-pong 26x between gravel (mine failed) and water (tunnel 8 bl. away -> unblocks gravel)!
    const badGravel: Set<string> = (nightWorkStepInner as any)._badGravel || ((nightWorkStepInner as any)._badGravel = new Set<string>())
    const gravelTries: Map<string, number> = (nightWorkStepInner as any)._gravelTries || ((nightWorkStepInner as any)._gravelTries = new Map<string, number>())
    if (have('gravel') > 0 || have('flint') > 0 || lighter()) { badGravel.clear(); gravelTries.clear() }
    const gravel = blocks.find(b => b.name === 'gravel' && b.nearest && !badGravel.has(JSON.stringify(b.nearest)))
    if (wantGravel && gravel && !lowHpNoFoodNight) add('gravel', 15, 'MineIron', () => JSON.stringify(gravel.nearest),
      async () => {
        const gKey = JSON.stringify(gravel.nearest)
        const nearStart = near3(gravel.nearest, 3)
        const res = nightWorkSafe && !nearStart ? await nightWorkPath(gravel.nearest)
          : await act('mine', { block: 'gravel', count: 4, radius: nightWorkSafe ? 4 : 24, dry: true, timeoutSeconds: 60 })
        if (!have('gravel') && !have('flint') && res?.status !== 'interrupted') {
          if (nearStart && (/не вижу gravel/.test(String(res?.error || '')) || !(res?.detail?.dug > 0))) {
            badGravel.add(gKey)
          } else if (!nearStart && Number(res?.detail?.dug) === 0) {
            const n = (gravelTries.get(gKey) || 0) + 1
            gravelTries.set(gKey, n)
            if (n >= 2) badGravel.add(gKey)
          }
        }
        return res
      })
    if (!known.portal && have('bucket') && !have('water_bucket') && !lowHpNoFoodNight) add('water', 40, 'GetWater',
      () => JSON.stringify(knownWater), () => nightWorkSafe ? nightWorkWater() : kitWaterHere())
    if (!known.portal && kit && have('water_bucket') && !lowHpNoFoodNight) {
      // Observe may have discovered lava since the job list was started.
      if (near3(known.lava, 12) && nightKitCastHere() && !jobs.some(j => j.id === 'cast')) castJob()
      else if (known.lava && (!near3(known.lava, 12) || !nightKitCastHere())) add('lava-path', lavaApproachSeconds(known.lava, lavaSourceKnown), 'LavaPoolPortal',
        () => JSON.stringify(known.lava), () => nightKitRoute() ? nightKitPath(known.lava)
          : nightWorkSafe ? nightWorkPath(known.lava) : approachCastLava())
    }
    const search = !known.portal && (!kit || !have('water_bucket') || !near3(known.lava, 12) || nightWorkBlocked('cast', nightWorkCastCause()) ||
      nightKitRoute() && (!nightKitCastHere() || nightKitPrices().lava > nightKitPrices().deep))
    const endgameTransit = !!known.portal && (have('ender_eye') >= 6 || !!known.stronghold || !!known.endPortal)
    const postPortalDig = !!known.portal && !endgameTransit && y() < 52 && (wantOre || wantCoal || have(COBBLE) < 64)
    if (search || postPortalDig) {
      // Do not send an empty bucket to deep lava. First water/kit/iron, then the deep lava band.
      const goal = !known.portal && kit && have('water_bucket') ? DEEP_Y : Math.min(16, y())
      const purpose = !kit ? 'набор: железо/гравий' : !have('water_bucket') ? 'вода' : 'лава'
      if (OW_HEAR && kit && have('water_bucket') && !known.portal) {
        const nowT = typeof gameClock !== 'undefined' ? gameClock.now() : 0
        const cached = typeof lastNightListen !== 'undefined' ? lastNightListen : null
        const needListen = !cached || !state.pos ||
          Math.hypot(state.pos.x - cached.x, state.pos.z - cached.z) >= 12 ||
          Math.abs(state.pos.y - cached.y) >= 8 ||
          (nowT - cached.t) >= 120000
        let sound = cached?.sound || null
        if (needListen) {
          const h = await act('portal', { mode: 'cast', listen: 16, timeoutSeconds: 30 })
          if (h.status === 'interrupted' || died || strategyInterrupted) return { progress: false }
          sound = h.detail?.heard?.[0] || null
          if (typeof lastNightListen !== 'undefined' && state.pos) {
            lastNightListen = { x: state.pos.x, y: state.pos.y, z: state.pos.z, t: nowT, sound }
          }
        }
        if (sound) {
          setHeardLava({ ...sound, from: { ...state.pos }, t: nowT })
          const vertical = Math.abs(sound.height || 0) > (sound.flat || 0)
          const direction = vertical ? (sound.height > 0 ? 'up' : 'down') : sound.dir
          const length = Math.max(1, Math.min(16, vertical ? Math.abs(sound.height) : (sound.flat || 0) + 3))
          add('sound', length * 2, 'ScoutLava', () => JSON.stringify(sound),
            () => act('tunnel', { direction, length, torchEvery: nightWorkSafe && have('torch') ? 8 : 0, timeoutSeconds: 90 }))
        }
      }
      // W162 (w160-l3-fullrun s2: crafted iron_pickaxe@9m, then nightWork burned all 250 swings on stone tunnels
      // because sit.pickLeft counted the sole iron_pickaxe -> entered Nether@29m with iron_pickaxe=0):
      // exclude 1 iron_pickaxe reserve (matching kit.ts stoneFromBag) from expendable night-dig swings.
      const hasHighPick = have(/^(diamond|netherite)_pickaxe$/) > 0
      const ironReserve = !hasHighPick && Array.isArray(sit.picks)
        ? Math.min(250, Math.max(0, ...sit.picks.filter(p => p && p.name === 'iron_pickaxe').map(p => Number(p.left) || 0)))
        : 0
      const expendablePickLeft = typeof sit.pickLeft === 'number' ? Math.max(0, sit.pickLeft - ironReserve) : null
      const hasTableOrPlanks = have('crafting_table') > 0 || have(/_planks$/) + 4 * have(LOGS) >= 4
      const canCraftPick = hasTableOrPlanks &&
        (have('stick') >= 2 || have(/_planks$/) >= 2 || have(LOGS) >= 1) &&
        (have(COBBLE) >= 3 || have('iron_ingot') >= 3 || have(/_planks$/) >= 3)
      const canCraftStonePick = have('crafting_table') > 0 &&
        (have('stick') >= 2 || have(/_planks$/) >= 2 || have(LOGS) >= 1) &&
        have(COBBLE) >= 3
      const pickTooLow = expendablePickLeft !== null && expendablePickLeft < 45 &&
        !(ironReserve > 0 ? canCraftStonePick : canCraftPick)
      // W168 (w167-l3-fullrun s3@35..44.4m): do NOT dig deeper (dig_down stairs) from shallow y>30 into dark caves
      // when carrying 0 food and wounded (hp <= 10) or hungry (food < 16) — stay shallow until dawn/food!
      const unsafeToDescend = lowHpNoFoodNight || (dim() === 'overworld' && noFoodInBag && y() > 30 && ((state.health ?? 20) <= 10 || (state.food ?? 20) < 16))
      // W174 (w173-l3 s4@15.3m at y=72, hp=7, 0 food, Skeleton 4.8 bl. outside night box -> 4x tunnel:east -> DIED):
      // at night on shallow ground (y>=45) when wounded (hp<=8) without food, do NOT break out sideways via tunnel!
      const unsafeShallowTunnel = lowHpNoFoodNight || (dim() === 'overworld' && sit.night && noFoodInBag && y() >= 45 && (state.health ?? 20) <= 8)
      // W179 (w178-l3 s1@15..17m: nightWork dug tunnel(north, 16) at y=59 right under sandy riverbed y=62 ->
      // sand x11 collapsed in water -> suffocation DIED): skip shallow horizontal tunnels right under sea level
      // (y 56..63) when nearby surface water or sand is already observed — descend via down:* first!
      const nearSeaWater = !!(typeof knownWater !== 'undefined' && knownWater && state.pos &&
        Math.hypot(knownWater.x - state.pos.x, knownWater.z - state.pos.z) <= 24 && (knownWater.y ?? 62) >= y() - 2)
      const shallowRiverbedTunnel = dim() === 'overworld' && sit.night && y() >= 56 && y() <= 63 &&
        (nearSeaWater || have('sand') >= 2 || have('red_sand') >= 2)
      if (!pickTooLow) {
        for (const direction of ['north', 'east', 'south', 'west']) {
          const remaining = Math.max(0, y() - goal), depth = Math.min(12, Math.ceil(remaining))
          const searchPrice = remaining * 3.25 + (!kit ? structureValue.SECONDS.iron : 60)
          // shortcut: stairs 3.25 s/level (467 receipts A1-A5), horizontal leg ~2 s/block; verify on paired snapshots.
          if (depth && !unsafeToDescend) add(`down:${direction}`, searchPrice, 'MineIron', () => `${purpose}:${goal}`,
            () => nightDownStairs(direction, depth))
          if (!unsafeShallowTunnel && !shallowRiverbedTunnel) {
            const length = 16
            const survey = known.tunnelSurvey
            add(`tunnel:${direction}`, searchPrice + length * 2, 'MineIron', () => `${purpose}:${goal}`,
              async () => {
                const from = { ...state.pos }
                const r = await act('tunnel', { direction, length, torchEvery: have('torch') ? 8 : 0, timeoutSeconds: 120 })
                if (!died && dim() === 'overworld') survey?.record(from, state.pos, direction)
                return r
              }, survey?.retraceSeconds(state.pos, direction, length))
          }
        }
      } else if (!sit.night) {
        add('wood-for-pick', 35, null,
          () => nightWorkItems(/_pickaxe$|_log$|_planks$|^stick$/), async () => {
            log(`рассвет: кирка на исходе (${expendablePickLeft ?? sit.pickLeft ?? 0}${ironReserve > 0 ? `, берегу iron_pickaxe ${ironReserve}` : ''}), дерева нет — наверх за брёвнами`)
            if (!sit.surface && typeof toSurface === 'function') await toSurface(2)
            await sense()
            if ((sit.surface || y() >= 50) && typeof lumber === 'function') {
              await lumber(4)
              await spares(200)
            }
            return { status: 'done' }
          })
      }
    }
    const pickIronReserve = have(/^(diamond|netherite)_pickaxe$/) > 0 || !Array.isArray(sit.picks)
      ? 0
      : Math.min(250, Math.max(0, ...sit.picks.filter(p => p && p.name === 'iron_pickaxe').map(p => Number(p.left) || 0)))
    const pickSpendLeft = Math.max(0, (sit.pickLeft ?? 0) - pickIronReserve)
    const canRefillStone = pickIronReserve === 0 || (
      have('crafting_table') > 0 &&
      (have('stick') >= 2 || have(/_planks$/) >= 2 || have(LOGS) >= 1) &&
      have(COBBLE) >= 3
    )
    if (pickSpendLeft < 48 && canRefillStone) add('pick', 20, null,
      () => nightWorkItems(/_pickaxe$|_log$|_planks$|^stick$|^crafting_table$|^(cobblestone|cobbled_deepslate|iron_ingot)$/), () => spares(48))
  }
  if (nightKitRoute()) {
    const p = nightKitPrices()
    for (const job of jobs) {
      // Replace only the old ambient prior. Observed combat damage and a missing floor still cost their full price.
      if (job.id === 'cast') {
        job.extra = nightWorkSafety.price({ ...sit.work, sealed: true, hp: state.health, night: sit.night, fight: sit.fight }, 120)
        job.price = job.seconds + job.extra
      }
      const terminal = job.id === 'water' ? (nightKitPoint(knownWater) ? p.water : p.deep) : job.id === 'lava-path' || job.id === 'cast' ? p.lava
        : /^(down:|tunnel:|sound$)/.test(job.id) ? p.deep + (job.id.startsWith('tunnel:') ? 32 : 0) : null
      if (terminal !== null) job.price += terminal - job.seconds
    }
  }
  // S: buy a real closed entrance only when it pays for the next available stationary job.
  // A predicted enclosure prices the alternative; only fresh sense() after shelter grants sealed work.
  if (stationaryPrice && !sit.surface && !sit.work?.sealed && !jobs.some(j => j.id === 'cover')) {
    const view = { ...sit.work, hp: state.health, night: sit.night, fight: sit.fight }
    const work = jobs.filter(j => stationary.test(j.id) && !nightWorkBlocked(j.id, j.cause()))
    const close = Number(sit.work?.coverSeconds)
    const closing = close + nightWorkSafety.price(view, close)
    const open = Math.min(...work.map(j => j.price))
    const shut = Math.min(...work.map(j => j.seconds + nightWorkSafety.price({ ...view, sealed: true }, j.seconds)))
    if (Number.isFinite(close) && close >= 0 && closing + shut < open) add('cover', closing, null,
      () => JSON.stringify(sit.work), async () => {
        const bx = await act('shelter', { mode: 'box' })
        // W146→W147: общий хелпер boxOrDigDown — unclosable → копать вниз (нора с крышей), гейт смягчён.
        return boxOrDigDown(bx, 'cover')
      })
  }
  const reasons = []
  const kitOnly = process.env.ND_IRON_FINISH_HERE === '1' && !sit.night && !known.portal && !READY.cast()
  // Уже подтверждённый отказ при тех же условиях: стоимость завершения этим шагом бесконечна.
  // Новая геометрия, свет, материалы, здоровье или боевой горизонт снова дают обычную цену.
  for (const job of jobs) if (nightWorkBlocked(job.id, job.cause())) {
    job.price = Infinity; job.refused = nightWorkFailures.get(job.id).why
  }
  for (const job of jobs.filter(j => !kitOnly || ['cover', 'light', 'torches', 'eat', 'smelt', 'craft', 'flint'].includes(j.id)).sort((a, b) => a.price - b.price)) {
    if (job.refused) { reasons.push(`${job.id}: ${job.refused}`); continue }
    if (nightWorkSafe && job.extra > job.seconds) { reasons.push(`${job.id}: NIGHT_RISK ${Math.round(job.extra)} с > выигрыш ${Math.round(job.seconds)} с`); continue }
    setStage('nightWork')
    // W130/s5: уборка перед печью и поднятый обратно мусор меняют порядок слотов.
    // Плавка должна принести металл или подготовить печь, освещение — изменить свет.
    const outcome = () => {
      const items = job.id === 'smelt' ? nightWorkItems(/^(iron_ingot|furnace|crafting_table)$/)
        : job.id === 'light' ? sit.work?.block
          : Object.entries(state.inventory || {}).sort()
      return JSON.stringify([items, state.health, state.food, known.lava, known.portal, dim()])
    }
    const before = outcome(), at = { ...state.pos }
    const bagBefore = { ...(state.inventory || {}) }
    log(`ночная работа: ${job.id}, цена ≈ ${Math.round(job.price)} с`)
    let r
    try { r = await job.run() } catch (e) {
      if (e.stopCampaign) throw e
      if (e.strategyInterrupted || died) return { progress: false }
      r = { error: e.message }
    }
    // W174 (w173-l3 s4@15.3m): record 0-move TACTICAL interruptions on tunnel:/down: so nightWork never hammers
    // the exact same Skeleton-blocked tunnel direction 3-4x in 1 second!
    if (r?.status === 'interrupted' && !died && /^(tunnel:|down:)/.test(job.id) &&
        Math.hypot(at.x - (state.pos?.x ?? at.x), at.y - (state.pos?.y ?? at.y), at.z - (state.pos?.z ?? at.z)) < 1) {
      const tacWhy = String(r?.detail?.stopped || 'прервано тактикой')
      nightWorkFailures.set(job.id, { at, cause: job.cause(), why: tacWhy, need: r?.detail?.need,
        mouth: r?.detail?.nightRefusal, dependency: nightWorkDependency(tacWhy, r?.detail?.need, r?.detail?.nightRefusal) })
    }
    if (r?.status === 'interrupted' || died || strategyInterrupted) return { progress: false }
    if (process.env.ND_NIGHT_WATER_ROUTE_MEMORY === '1' && job.id !== 'water' && (r?.detail?.dug || 0) > 0) nightWaterRoutes.clear()
    await refresh(); await sense()
    // W127/s27: пока закрывали укрытие, снова оказались в воде. Остальные работы оценены на суше.
    if (sit.inWater && !died) { await leaveWater(); return { progress: false } }
    // ND_NIGHT_OWN_TUNNEL=1 (owC7-01): штрек/спуск, не вскрывший ни блока и не давший ни предмета, прошёл по своему же ходу —
    // это не работа; иначе north/south по одному 16-бл. штреку «двигали тело» всю ночь (10 игр. мин с 2 слитками из 4).
    // Отказ — в клетке старта: оттуда это направление пусто, из другой клетки оно снова по цене.
    const ownLeg = process.env.ND_NIGHT_OWN_TUNNEL === '1' && /^(tunnel:|down:)/.test(job.id) && Number(r?.detail?.dug) === 0 &&
      !Object.entries(state.inventory || {}).some(([k, v]) => Number(v) > (Number(bagBefore[k]) || 0))
    const coverFail = job.id === 'cover' && /не удалось закрыться/.test(String(r?.detail?.stopped || ''))
    const progress = !ownLeg && !coverFail && (before !== outcome() ||
      Math.hypot(at.x - state.pos.x, at.y - state.pos.y, at.z - state.pos.z) >= 1 || (r?.detail?.dug || 0) > 0)
    const why = String(r?.detail?.stopped || r?.error || (ownLeg ? 'свой ход: новых блоков 0' : !progress ? 'без прогресса' : ''))
    if (why) {
      nightWorkFailures.set(job.id, { at: ownLeg ? at : { ...state.pos }, cause: job.cause(), why, need: r?.detail?.need,
        mouth: r?.detail?.nightRefusal, dependency: nightWorkDependency(why, r?.detail?.need, r?.detail?.nightRefusal) })
      reasons.push(`${job.id}: ${why}`)
    } else nightWorkFailures.delete(job.id)
    if (progress) return { progress: true }
    if (sit.surface) {
      if (process.env.ND_OW_NIGHT_RELOCATE_REACH === '1') break
      return null
    }
  }
  if (kitOnly) return { progress: false }
  // L: the surface relocation below was unreachable after this unconditional return.
  if (sit.surface && process.env.ND_OW_NIGHT_RELOCATE_REACH !== '1') return null
  setStage('nightWork')
  const why = `ночь: нет доступной работы — ${reasons.join('; ') || (known.portal ? 'портал есть, нужны еда/путь; местная подготовка закончена' : 'нет инструмента или доступных целей')}`
  log(why)
  // ND_NIGHT_RELOCATE=1: все работы отказали здесь (берег — вниз нельзя, вода; шаг из коробки — NIGHT_RISK) — ожидание до рассвета
  // стоит его секунды; отход на сухое место в 16–24 бл. стоит риска пути по ночной цене. Дороже ждать — иду (owK6-base21b-s4: 145
  // отказов «стен 0/4» на берегу за ночь). Своё место не повторяю: после отхода — новые работы на новом месте.
  if (process.env.ND_NIGHT_RELOCATE === '1' && nightWorkSafe && sit.surface && (sit.night || sit.dusk) && !died && have(/_pickaxe$/) && state.pos) {
    const t = Number.isFinite(sit.tod) ? sit.tod : null
    const toDawn = t !== null && t >= 11840 && t < 23460 ? (23460 - t) / 20 : 0
    const walkS = 12, cost = walkS + nightWorkSafety.price({ ...sit.work, walls: 0, roof: false, sealed: false, hp: state.health, night: true, fight: sit.fight }, walkS)
    const key = `${Math.round(state.pos.x / 8)},${Math.round(state.pos.z / 8)}`
    if (toDawn > cost && !nightRelocated.has(key)) {
      nightRelocated.add(key)
      log(`ночь: работы здесь нет, до рассвета ${Math.round(toDawn)} с ждать дороже отхода ≈ ${Math.round(cost)} с — ухожу на сухое место`)
      const from = { ...state.pos }
      await awayFromWater(20)
      await refresh(); await sense()
      if (state.pos && Math.hypot(state.pos.x - from.x, state.pos.z - from.z) >= 6) return { progress: true }
    }
  }
  if (sit.surface) return null
  if (!nightWorkSafe) await act('refuge', { minHp: 20, maxSeconds: 60, stayIn: true, why })
  if (!died) await act('wait', { seconds: 5 }) // observation polling, never re-admits a refused job
  // W173 (w172-l3 s3@94..95.6m: light "факел не встал" inside a sealed night box was excluded from `stationary`,
  // setting stationaryOnly=false -> loopNight fired unstuck{} 4x and ejected bot out of its safe night box into Skeletons):
  // include cover/light in stationaryOnly so sealed shelters never trigger physical unstuck!
  // W173 + W203 (w202-l3/s1@49..53m): include cover/light AND NIGHT_RISK-refused/blocked `enter` in stationaryOnly
  // so sealed night shelters waiting out NIGHT_RISK on a far surface portal never fire unstuck{} onto the night surface!
  const stationaryDone = /^(cover|light|torches|eat|pick|craft|cook|smelt|flint)$/
  const jobStationaryOrNightBlockedEnter = (job: any) =>
    stationaryDone.test(job.id) || (job.id === 'enter' && (!!job.refused || (nightWorkSafe && job.extra > job.seconds)))
  return { progress: false, stationaryOnly: !!sit.work?.sealed && jobs.every(jobStationaryOrNightBlockedEnter) }
}

export { nightWorkEnabled, nightWorkHere, nightWorkStep, boxOrDigDown }

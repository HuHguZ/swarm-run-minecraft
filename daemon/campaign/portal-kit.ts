'use strict'
// Набор на портал: литьё для набора, вода рядом, кремень.
import { OW_HEAR } from './flags'
import { strategyInterrupted, state, sit, died, known, stairEntrance, waterSearchFailedView, waterSearchView,
  surfaceShaft, knownWater, lavaSourceKnown, setKnownWater, setStage, setWaterSearchView } from './state'
import { log } from './log'
import { have, y, dim, portalFar, portalBuckets, lighter, todNow } from './queries'
import { refresh, sense } from './observe'
import { act, duringNightTrip } from './act'
import { craft, smeltAll } from './kit'
import { structureValue } from './scout'
import { graphFact, intelligence } from './strategy-bridge'
import * as gameClock from '../src/game-clock'
let castKitSupplyFailure = ''
let castSourceRecoveryFailure: any = null
let failedSurfaceWaterLeg = ''

// Воду действительно видели с поверхности. Ценим выход к ней против такого же перехода на рассвете.
// Повторная оценка каждые 32 блока позволяет отдать управление тактике при встрече с мобом.
export async function nightWaterLeg () {
  const q = known.water, from = state.pos
  if (process.env.ND_OW_NIGHT_TRIP !== '1' || !q || !from || !sit.surface || (!sit.night && !sit.dusk) ||
      dim() !== 'overworld' || died || known.portal || !have('bucket') || have('water_bucket')) return false
  const t = todNow()
  if (t == null || t >= 23460 || t < 11840) return false
  const dx = q.x - from.x, dz = q.z - from.z, flat = Math.hypot(dx, dz)
  const walk = Math.max(0, flat - 4) / 2.5 + Math.abs(q.y - from.y) * 2 + 12
  const dawn = (23460 - t) / 20
  const danger = (1 + (sit.foes || 0)) * 20 / Math.max(1, state.health ?? 20) * Math.max(1, 14 / Math.max(1, state.food ?? 20))
  const exposure = Math.min(walk, dawn) * structureValue.NIGHT_SECONDS * danger * (sit.inWater ? 2 : 1)
  if (exposure >= dawn) return false
  const cause = [q.x, q.y, q.z, Math.floor(from.x / 4), Math.floor(from.z / 4)].join(',')
  if (failedSurfaceWaterLeg === cause) return false
  setStage('water')
  log(`ночной путь к виденной воде ${q.x},${q.y},${q.z}: путь и риск ≈ ${Math.round(walk + exposure)} с, на рассвете ≈ ${Math.round(walk + dawn)} с`)
  if (flat > 5) {
    const fraction = Math.min(1, 32 / flat)
    const r = await duringNightTrip(() => act('goto', { x: Math.round(from.x + dx * fraction), z: Math.round(from.z + dz * fraction),
      range: 3, surface: 'strict', timeoutSeconds: 45 }))
    if (r.status === 'interrupted' || died || strategyInterrupted) return true
  }
  const remaining = state.pos ? Math.hypot(q.x - state.pos.x, q.z - state.pos.z) : Infinity
  if (remaining <= 8) {
    const r = await act('bucket', { fluid: 'water', radius: 12 })
    if (r.status === 'interrupted' || died || strategyInterrupted || have('water_bucket')) return true
  }
  if (remaining <= 8 || remaining >= flat - 1) failedSurfaceWaterLeg = cause
  return true
}
// A carried second bucket costs no extra iron; it can rescue a shore the one-bucket geometry cannot use.
async function castForKit (params) {
  const one = portalBuckets() === 1
  const args = { ...params, ...(one ? { one: true, hint: undefined } : {}) }
  let r = await act('portal', args)
  // The casting walk cannot bridge or dig below its feet. The campaign can route to the planned bank.
  const shore = r.detail?.shore
  if (shore && r.status === 'done' && !died && !strategyInterrupted && state.pos) {
    const deadline = gameClock.now() + ((params.timeoutSeconds ?? 420) - r.detail.seconds) * 1000
    const left = () => Math.floor((deadline - gameClock.now()) / 1000)
    if (left() < 5) return r
    const move = await act('goto', { ...shore, range: 1, surface: false, descent: false, pearl: false,
      pathWait: true, timeoutSeconds: Math.min(45, left()) })
    if (move.status === 'interrupted' || died || strategyInterrupted) return move
    const at = state.pos
    if (at && Math.hypot(Math.floor(at.x) - shore.x, Math.floor(at.y) - shore.y, Math.floor(at.z) - shore.z) <= 1 && left() > 0) {
      r = await act('portal', { ...args, timeoutSeconds: left() })
    }
  }
  // Nearby remembered lava can be a flow or hidden from this view; distance alone cannot admit another cast.
  if (process.env.ND_CAST_SOURCE_RECOVER === '1' && known.lava && r.status !== 'interrupted' && !died && !strategyInterrupted &&
      /^не вижу лавы-источника/.test(String(r.detail?.stopped || ''))) {
    // W183 (w182-l3 s4@56..63m): check <=12-bl. radial proximity (no grid-boundary aliasing!) so 1-2 bl. shifts
    // around a flowing hillside lava waterfall don't re-run explore(30s) 5+ times on the same non-source flow!
    const nearSrcFail = () => {
      const f = castSourceRecoveryFailure
      if (!f || typeof f !== 'object' || f.dim !== state.dimension || f.sealed !== !!(sit.work && sit.work.sealed)) return false
      if (!state.pos || !f.pos || !f.lava) return false
      const dPos = Math.hypot(state.pos.x - f.pos.x, state.pos.y - f.pos.y, state.pos.z - f.pos.z)
      const dLava = Math.hypot(known.lava.x - f.lava.x, (known.lava.y ?? state.pos.y) - f.lava.y, known.lava.z - f.lava.z)
      return dPos <= 12 && dLava <= 12
    }
    if (nearSrcFail()) return { ...r, detail: { ...r.detail, retryBlocked: true } }
    log('литьё: лава в памяти, источника отсюда нет — новая точка обзора, бюджет 30 с')
    const view = await act('explore', { block: 'lava', lavaSource: true, newView: true, radius: 24,
      stepDistance: 8, surface: !!sit.surface, timeoutSeconds: 30 })
    if (view.status === 'interrupted' || died || strategyInterrupted) return view
    if (view.detail?.found === 'lava') {
      castSourceRecoveryFailure = null
      r = await act('portal', args)
    }
    if (r.status !== 'interrupted' && !died && !strategyInterrupted && /^не вижу лавы-источника/.test(String(r.detail?.stopped || ''))) {
      castSourceRecoveryFailure = {
        dim: state.dimension,
        sealed: !!(sit.work && sit.work.sealed),
        pos: state.pos ? { x: state.pos.x, y: state.pos.y, z: state.pos.z } : null,
        lava: known.lava ? { x: known.lava.x, y: known.lava.y ?? (state.pos ? state.pos.y : 0), z: known.lava.z } : null
      }
    }
  }
  if (process.env.ND_OW_KIT_FRAME !== '0' && one && r.status !== 'interrupted' && !died && !strategyInterrupted &&
      /места на берегу нет|лавы со столба не достать|лавы в досягаемости нет/.test(String(r.detail?.stopped || ''))) {
    const castPos = state.pos ? { x: state.pos.x, y: state.pos.y, z: state.pos.z } : null
    const supplyKey = () => JSON.stringify([state.pos, have('iron_ingot'), have('raw_iron'), have(/bucket$/), r.detail?.site, r.detail?.stopped])
    if (have(/bucket$/) < 2 && castKitSupplyFailure !== supplyKey()) {
      const s = await intelligence.environment.observe()
      const scout = intelligence.registry.get('ScoutLava'), iron = intelligence.registry.get('MineIron')
      const bars = Math.max(0, 3 - have('iron_ingot')), ore = Math.max(0, bars - have('raw_iron'))
      const second = 20 + bars * 10 + ore * structureValue.SECONDS.iron + (ore ? iron.estimateRisk(s) * 3600 : 0)
      const top = stairEntrance?.y ?? surfaceShaft?.top ?? y()
      // shortcut: shaft receipts give about 2 s/block; replace with measured route ETA after paired scenes.
      const exit = sit.surface ? 0 : Math.max(0, top - y()) * 2
      const search = scout.estimateCost(s) / 20 + scout.estimateRisk(s) * 3600 + exit
      log(`литьё: второе ведро ≈ ${Math.round(second)} с, новая разведка ≈ ${Math.round(search)} с`)
      if (second < search) {
        if (ore) {
          const mined = await act('mine', { block: 'iron_ore,deepslate_iron_ore', count: ore, radius: 16, dry: true, timeoutSeconds: 45 })
          if (mined.status === 'interrupted' || died || strategyInterrupted) return mined
        }
        if (have('iron_ingot') + have('raw_iron') >= 3 && have('iron_ingot') < 3) await smeltAll('raw_iron', 'iron_ingot', { max: 3 - have('iron_ingot') })
        if (died || strategyInterrupted) return r
        if (have('iron_ingot') >= 3) await craft('bucket')
        if (died || strategyInterrupted) return r
        if (have(/bucket$/) < 2) castKitSupplyFailure = supplyKey()
      }
    }
    if (have(/bucket$/) >= 2) {
      // W183 (w182-l3 s2@123m): smelt/craft/mine(crafting_table) stepped 1-3 bl. back behind tunnel wall,
      // causing 2-bucket portal(cast) to return "не вижу лавы-источника" and blacklist a valid lava lake!
      if (castPos && state.pos && Math.hypot(state.pos.x - castPos.x, state.pos.y - castPos.y, state.pos.z - castPos.z) >= 0.8) {
        const back = await act('goto', { x: Math.round(castPos.x), y: Math.round(castPos.y), z: Math.round(castPos.z), range: 1, surface: false, timeoutSeconds: 20 })
        if (back && (back.status === 'interrupted' || died || strategyInterrupted)) return back
      }
      return act('portal', { ...params, one: undefined, hint: undefined })
    }
    return r
  }
  if (one && r.status !== 'interrupted' && !died && have(/bucket$/) >= 2 && /места на берегу нет/.test(String(r.detail?.stopped || ''))) {
    log('литьё: берег для одного ведра не подходит, два ведра уже с собой — другая раскладка')
    return act('portal', { ...params, hint: undefined, windows: false })
  }
  return r
}
async function kitWaterHere () {
  if (process.env.ND_OW_KIT_WATER === '0' || dim() !== 'overworld' || !state.pos || died || !have('bucket') || have('water_bucket')) return false
  const interrupted = r => r.status === 'interrupted' || died || strategyInterrupted
  const first = await act('bucket', { fluid: 'water', radius: 48 })
  if (interrupted(first)) return null
  if (have('water_bucket')) return true
  if ((sit.night || sit.dusk) && sit.surface && known.water && await nightWaterLeg()) return have('water_bucket') > 0 || null
  const top = stairEntrance?.y ?? surfaceShaft?.top ?? Math.max(64, y())
  // shortcut: 40 s is GetWater's graph price, 2 s/block is the measured shaft ascent ETA.
  const outside = 40 + (sit.surface ? 0 : Math.max(0, top - y()) * 2)
  if (knownWater) {
    const q = knownWater, flat = Math.hypot(q.x - state.pos.x, q.z - state.pos.z)
    if (flat / 2.5 + Math.abs(q.y - y()) * 2 + 12 < outside) {
      if (Math.hypot(flat, q.y - y()) > 4 && interrupted(await act('goto', { ...q, range: 3, surface: false, descent: false, timeoutSeconds: 45 }))) return null
      // W6-4b: only attempt 8-block waterHint scoop if we actually reached within 10 blocks of knownWater.
      const distAfter = state.pos ? Math.hypot(q.x - state.pos.x, (q.y ?? y()) - state.pos.y, q.z - state.pos.z) : Infinity
      if (distAfter <= 10) {
        if (interrupted(await act('portal', { mode: 'cast', waterHint: q, timeoutSeconds: 120 }))) return null
      }
      if (have('water_bucket')) return true
      // Забыть воду — только если дошёл до неё: подход по тайм-ауту (owG3-10: goto 45 с встал на полпути) не делает увиденное озеро
      // ложным, а без него ночной подъём к озеру и литьё (NIGHT_SKY_CAST) не начинались — 8 мин поиска воды под землёй.
      if (!state.pos || distAfter <= 8) setKnownWater(null)
    }
  }
  if (!OW_HEAR || sit.surface || died || strategyInterrupted) return false
  const h = await act('portal', { mode: 'cast', listen: 16, fluid: 'water', timeoutSeconds: 30 })
  if (interrupted(h)) return null
  const heard = h.detail?.heard?.[0]
  if (!heard || died || strategyInterrupted) return false
  const length = Math.max(1, Math.min(16, (heard.flat || 0) + 3))
  if (length * 2 + Math.abs(heard.height || 0) * 2 + 12 >= outside) return false
  log(`вода рядом: слышу ${heard.dir}, ~${heard.dist} бл.; короткий подкоп дешевле подъёма`)
  const vertical = Math.abs(heard.height || 0) > (heard.flat || 0)
  const t = await act('tunnel', { direction: vertical ? (heard.height > 0 ? 'up' : 'down') : heard.dir,
    length: vertical ? Math.min(16, Math.abs(heard.height)) : length, torchEvery: 0, timeoutSeconds: 90 })
  if (interrupted(t)) return null
  const wet = /вода (?:у|на) (-?\d+),(-?\d+),(-?\d+)/.exec(String(t.detail?.stopped || ''))
  if (wet && interrupted(await act('portal', { mode: 'cast', waterHint: { x: +wet[1], y: +wet[2], z: +wet[3] }, timeoutSeconds: 120 }))) return null
  if (!have('water_bucket') && interrupted(await act('bucket', { fluid: 'water', radius: 32 }))) return null
  return have('water_bucket') > 0
}

async function waterSearchDirection () {
  if (process.env.ND_OW_KIT_WATER === '0' || !sit.surface || !state.pos) return null
  // Surface-water prior, not a height gate: search near the valley costs less than staying high.
  const price = floorY => 80 / 2.5 + Math.max(0, floorY + 1 - 64) * 2
  let best = price(y() - 1), direction = null
  const hits = []
  for (const pitch of [20, 45]) for (const [yaw, dir] of [[0, 'south'], [90, 'west'], [180, 'north'], [270, 'east']]) {
    const r = await act('perceive', { mode: 'surface', yaw, pitch, maxDist: 96 })
    if (r.status === 'interrupted' || died || strategyInterrupted) return undefined
    const s = r.detail?.surface
    hits.push(s ? [s.name, s.pos, s.water] : null)
    if (!s?.pos || s.water || /water|lava|leaves|_log$/.test(String(s.name))) continue
    const score = price(s.pos.y)
    if (score < best) { best = score; direction = dir }
  }
  setWaterSearchView(JSON.stringify([['x', 'y', 'z'].map(k => Math.floor(state.pos[k])), hits]))
  if (waterSearchView === waterSearchFailedView) return undefined
  return direction
}

// O: one cheap visible dry gravel block before the deep shaft. The existing
// ensureFlint can recycle that carried block later; no ore, map or hidden-cell input.
const earlyFlintSeen = new Set<string>()
async function earlyFlint () {
  // ND_OW_GRAVEL_EARLY=1: гравий на виду поверху до спуска за железом — 6 блоков (≈ 47 % кремня сразу, остальное — помол), без условия
  // «лава известна»: после набора поиск гравия поверху шёл до 11 мин (owG3-07: ведро 19, огниво 30; owG3-01: ведро на 10-й, огнива нет до 40-й).
  if (process.env.ND_OW_GRAVEL_EARLY === '1' && dim() === 'overworld' && !known.portal && state.playPolicy?.mode === 'speedrun' &&
      sit.surface && !sit.night && !sit.foes && (state.health ?? 20) >= 12 && state.pos && !lighter() && !have('flint') && have('gravel') < 6) {
    const key = JSON.stringify(['g', Math.floor(state.pos.x / 16), Math.floor(state.pos.z / 16)])
    if (earlyFlintSeen.has(key)) return true
    earlyFlintSeen.add(key)
    log('ранний гравий: видимый сухой гравий рядом до спуска — до 6 блоков, бюджет 25 с')
    const r = await act('mine', { block: 'gravel', count: 6 - have('gravel'), radius: 24, dry: true, fair: true, timeoutSeconds: 25 })
    await refresh()
    return r.status !== 'interrupted' && !died && !strategyInterrupted
  }
  if (process.env.ND_OW_FAST_FLINT !== '1' || dim() !== 'overworld' || known.portal ||
      state.playPolicy?.mode !== 'speedrun' || !sit.surface || sit.night || sit.dusk || sit.foes ||
      (state.health ?? 20) < 12 || !lavaSourceKnown || !known.lava || !state.pos ||
      (known.lava.y ?? -64) < 50 || Math.hypot(known.lava.x - state.pos.x, known.lava.z - state.pos.z) > 96 ||
      have('flint') || have('gravel') || have('flint_and_steel') || have('fire_charge')) return true
  if (died || strategyInterrupted) return false
  const key = JSON.stringify([known.lava, Math.floor(state.pos.x / 16), Math.floor(state.pos.z / 16)])
  if (earlyFlintSeen.has(key)) return true
  earlyFlintSeen.add(key)
  log('ранний гравий: один видимый сухой блок рядом, бюджет 12 с; отказ — сразу к железу')
  const r = await act('mine', { block: 'gravel', count: 1, radius: 12, dry: true, fair: true, timeoutSeconds: 12 })
  await refresh()
  return r.status !== 'interrupted' && !died && !strategyInterrupted
}

// Гравий под землёй: видимый в 24 — копать; нет — штрек 16 по новой породе (север, восток, север, восток: ни одно колено не идёт
// по своему ходу) и снова взгляд. Четыре колена ≈ 2 мин — дешевле подъёма и поиска поверху в сумерках.
async function flintBelow (until: number) {
  // W22 (w21-l2-ow slot-3): cap underground gravel tunneling across repeated CraftPortalKit turns (4 legs total per
  // underground area) so we don't burn 9 min digging 4x4 dry drifts without surfacing for abundant surface gravel.
  const mem: { legs: number; at: { x: number; z: number } | null } =
    (flintBelow as any)._mem || ((flintBelow as any)._mem = { legs: 0, at: null })
  const posNow = state.pos && Number.isFinite(state.pos.x) && Number.isFinite(state.pos.z) ? state.pos : null
  if (posNow && mem.at && Math.hypot(posNow.x - mem.at.x, posNow.z - mem.at.z) >= 80) {
    mem.legs = 0
    mem.at = null
  }
  const legs = ['north', 'east', 'north', 'east']
  if (mem.legs >= legs.length) return
  for (let k = 0; k <= legs.length && !have('flint') && !have('gravel') && !died && !strategyInterrupted && gameClock.now() < until; k++) {
    const g = await act('mine', { block: 'gravel', dry: true, count: 4, radius: 24, timeoutSeconds: 45 })
    await refresh()
    if (have('gravel') || have('flint')) { mem.legs = 0; mem.at = null; break }
    if (g.status === 'interrupted' || k === legs.length || mem.legs >= legs.length) break
    if (k === 0) log('кремень: я под землёй — гравий ищу здесь штреками, а не поверху')
    if (posNow && !mem.at) mem.at = { x: posNow.x, z: posNow.z }
    const dir = legs[mem.legs % legs.length]
    mem.legs++
    const t = await act('tunnel', { direction: dir, length: 16, torchEvery: have('torch') ? 8 : 0, timeoutSeconds: 90 })
    await refresh()
    if (t.status === 'interrupted' || (t.detail?.need)) break
  }
}

const flintSearchSeen = new Set<string>()
let flintSearchViews = 0
async function ensureFlint () {
  if (have('flint_and_steel') || have('fire_charge')) return true
  // Current body pose after an actual search look, never coordinates of hidden gravel.
  const view = () => state.pos && ['x', 'y', 'z'].every(axis => Number.isFinite(state.pos[axis]))
    ? [dim(), ...['x', 'y', 'z'].map(axis => Math.floor(state.pos[axis] / 16))].join(':') : null
  const initialView = view()
  if (initialView) flintSearchSeen.add(initialView)
  const until = gameClock.now() + 180000
  // ND_OW_FLINT_BELOW=1 (ow 27.10): кремень нужен, а я под землёй — гравий здесь (видимый в стенах; нет — короткие штреки по новой
  // породе: ore_gravel 1.21 — 14 жил до 33 бл. на чанк по всей высоте), а не подъём к разведке поверху (b1 27.10: к 8–9-й мин
  // железо, ведро и кирка готовы на y15, подъём 44 бл. 1–2 мин, наверху сумерки — ночь без кремня впустую).
  if (process.env.ND_OW_FLINT_BELOW === '1' && dim() === 'overworld' && !have('flint') && !have('gravel') && !died) {
    await sense()
    if (!sit.surface && y() < 56) await flintBelow(until)
  }
  if (!have('flint') && have('gravel') && !died) {
    const r = await act('flint_grind', { max: 40, timeoutSeconds: 90 })
    await refresh()
    if (r.status === 'interrupted') return false
  }
  for (let k = 0; k < 4 && !have('flint') && !died && gameClock.now() < until; k++) {
    if ((state.health ?? 20) < 12) { log('кремень: мало хп — поиск гравия прекращаю'); break }
    const g = await act('mine', { block: 'gravel', dry: true, count: 8, radius: 48, timeoutSeconds: Math.min(60, (until - gameClock.now()) / 1000) })
    if (g.status === 'interrupted') { log('кремень: копку прервали — поиск гравия прекращаю'); break }
    await refresh()
    if (!have('flint') && have('gravel') && gameClock.now() + 5000 < until) {
      const r = await act('flint_grind', { max: 40, timeoutSeconds: Math.min(90, (until - gameClock.now()) / 1000) })
      await refresh()
      if (r.status === 'interrupted') return false
    }
    if (have('flint') || died || gameClock.now() >= until) break
    if (!(g.detail && g.detail.dug)) {
      const e = await act('explore', { block: 'gravel', dry: true, surface: true, radius: 48, stepDistance: 60, timeoutSeconds: Math.min(60, (until - gameClock.now()) / 1000) })
      if (e.status === 'interrupted') return false
      const seen = view()
      const fresh = seen && e.status === 'done' && !e.detail?.stuck && !strategyInterrupted && !died && !flintSearchSeen.has(seen)
      if (fresh) { flintSearchSeen.add(seen); flintSearchViews++; graphFact('flint_search_views', flintSearchViews) }
      if (!e.detail?.found && !fresh) break
    }
  }
  if (have('flint') && !have('iron_ingot') && known.portal && portalFar() < 48) await act('chest_take', { item: 'iron_ingot', count: 1 })
  if (have('flint') && have('iron_ingot')) await craft('flint_and_steel')
  return have('flint_and_steel') > 0
}

export { castForKit, kitWaterHere, waterSearchDirection, ensureFlint, earlyFlint }

'use strict'
// Переходы: отход от точки, путь к цели поверху, возврат из Ада.
import { EYES_NEED } from './flags'
import { stage, tacticalRevision, state, sit, hunting, died, known, heading, setHeading, returningFromNether, setReturningFromNether } from './state'
import { log } from './log'
import { have, dim, portalFar, nearBastion, fillerCount, goldOn, lighter, pearlsNow } from './queries'
import { sense, refresh } from './observe'
import { eyesWant, nextBastion } from './nether-plan'
import { act } from './act'
import { nightGuard } from './guards'
import { unclutter, ensurePick } from './kit'
import { stageRun } from './stages/table'
import { toSurface } from './underground'
import * as gameClock from '../src/game-clock'
import * as path from 'path'
const LEASH = 660
const HUNT_LEASH = 660
async function homeLeash () {
  if (stage === 'stronghold' || stage === 'dragon' || (have('ender_eye') >= Math.min(10, EYES_NEED) && known.stronghold)) return
  if (portalFar() > (hunting ? HUNT_LEASH : LEASH) + 30) { log(`далеко от портала (${Math.round(portalFar())}) — назад к базе`); await goToward(known.portal, 24) }
}
async function walkAway (dist, turn = 0, targetY?: number) {
  if (dim() === 'overworld' && sit.inWater && (state.pos?.y ?? 64) < 55) {
    log(`отход из-под земли в воде (y ${Math.round(state.pos?.y ?? 0)}) — вместо goto surface:strict поднимаюсь вверх`)
    return act('surface', { targetY: Math.round((state.pos?.y ?? 40) + 6), timeoutSeconds: 25, preferPillar: true })
  }
  setHeading(heading + turn)
  let x = Math.round(state.pos.x + Math.cos(heading) * dist)
  let z = Math.round(state.pos.z + Math.sin(heading) * dist)
  const leash = hunting ? HUNT_LEASH : LEASH
  if (known.portal && dim() === 'overworld' && Math.hypot(x - known.portal.x, z - known.portal.z) > leash) {
    setHeading(Math.atan2(known.portal.z - state.pos.z, known.portal.x - state.pos.x) + (Math.random() - 0.5) * 1.6)
    x = Math.round(state.pos.x + Math.cos(heading) * dist)
    z = Math.round(state.pos.z + Math.sin(heading) * dist)
  }
  const r = await act('goto', { x, y: targetY, z, range: 4, timeoutSeconds: Math.max(30, Math.round(dist * 1.5)), surface: 'strict' })
  // Поверху пути нет ни в одну сторону (берег, остров: s8c-b-v1-2 — 8 мин «No path» с одной клетки за брёвнами) — тот же отход
  // обычным goto (вплавь, через холм), не стоять на месте. ND_WALK_LOOSE=0 — прежнее.
  if (r.status !== 'done' && /No path|нечем строить/i.test(String(r.error || '')) && process.env.ND_WALK_LOOSE !== '0' && !died) {
    // Из ямы не вылезти — «нечем строить» (s8c-c-v1-2: яма без кирки и блоков, 8 мин на месте): земля/песок рукой — блоки на ступень.
    if (/нечем строить/.test(String(r.error || '')) && fillerCount() < 4) await act('mine', { block: 'dirt,grass_block,coarse_dirt,podzol,rooted_dirt,sand,red_sand,gravel,mud,clay', count: 6, radius: 8, timeoutSeconds: 40 })
    return act('goto', { x, y: targetY, z, range: 4, timeoutSeconds: Math.max(30, Math.round(dist * 1.5)), surface: targetY === undefined ? undefined : 'strict' })
  }
  return r
}

async function awayFrom (p, dist = 24) {
  await sense()
  if (!sit.surface && dim() === 'overworld' && !(await toSurface(2))) {
    throw new Error('не вышел наверх — отход поверху не запускаю')
  }
  await refresh()
  if (!p) return walkAway(dist, Math.PI / 2)
  let dx = state.pos.x - p.x
  let dz = state.pos.z - p.z
  const n = Math.hypot(dx, dz)
  if (n < 0.5) { dx = Math.cos(heading); dz = Math.sin(heading) } else { dx /= n; dz /= n }
  return act('goto', { x: Math.round(state.pos.x + dx * dist), z: Math.round(state.pos.z + dz * dist), range: 4, timeoutSeconds: 60, surface: 'strict' })
}

function netherVia (from, to) {
  const chain = [known.netherPortal, ...(known.bastions || [])].filter(Boolean)
  if (chain.length < 2 || !from || !to) return []
  const P = []; const at = new Array(chain.length).fill(-1)
  let k0 = 0
  for (let k = 1; k < chain.length; k++) {
    const leg = chain[k].via
    if (!Array.isArray(leg) || !leg.length) { if (P.length) break; k0 = k; continue }
    if (!P.length) at[k - 1] = 0
    P.push(...leg); at[k] = P.length - 1
  }
  if (P.length < 2) return []
  const d3 = (a, p) => Math.hypot(a[0] - p.x, a[2] - p.z) + Math.abs(a[1] - (Number.isFinite(p.y) ? p.y : a[1])) * 0.5
  let i = -1; let bd = Infinity
  P.forEach((a, n) => { const d = d3(a, from); if (d < bd) { bd = d; i = n } })
  if (bd > 160) i = -1
  let j = -1; let bj = Infinity
  chain.forEach((c, k) => { if (at[k] < 0) return; const d = Math.hypot(c.x - to.x, c.z - to.z); if (d < bj) { bj = d; j = at[k] } })
  if (i < 0 || j < 0 || bj > 160 || i === j || k0 < 0) return []
  return i < j ? P.slice(i, j + 1) : P.slice(j, i + 1).reverse()
}

// W122/s12: на краю пещеры повторная лестница по текущему взгляду и колодец
// под ногами оба попадали в пустоту. Пробуем другие стороны только после
// отказа у уступа. Направление задают координаты портала и результат хода,
// без подсказок о скрытых блоках под соседними клетками.
async function homePortalStairs (home, depth: number) {
  const revision = tacticalRevision
  const { x, y, z } = state.pos
  const sides: [string, number][] = [['east', home.x - x], ['west', x - home.x], ['south', home.z - z], ['north', z - home.z]]
  let step
  for (const [direction, toward] of sides.sort((a, b) => b[1] - a[1])) {
    // Уводящую от рамы сторону проверяем одной ступенью, затем выбираем путь заново.
    const length = toward < 0 ? 1 : Math.min(depth, Math.max(4, Math.round(toward)))
    step = await act('dig_down', { mode: 'stairs', direction, depth: length, torchEvery: 0, maxFallHp: 0, timeoutSeconds: 90 })
    await refresh()
    if (step.status !== 'done' || !step.detail?.ledge || died || dim() !== 'the_nether' || tacticalRevision !== revision ||
        sit.inLava || sit.onFire || !state.pos || state.pos.y !== y || state.pos.x !== x || state.pos.z !== z) break
  }
  return step
}

let bastionWalkRefusals = 0
let netherDetourState: { x: number; y: number; z: number; tx: number; tz: number; offset: number } | null = null
interface TravelReport { bruteAt?: { x: number; y: number; z: number }; home?: boolean; interrupted?: boolean }
async function goToward (p, range = 6, frKeep = 1, sealedFrom: number | null = null, report?: TravelReport) {
  const fromWorld = dim()
  const fromRevision = tacticalRevision
  const receipt = fromWorld === 'the_nether' && process.env.ND_BASTION_WALK_RECEIPT === '1'
  const site = fromWorld === 'the_nether' ? nextBastion() : null
  const approachingBastion = site && Math.hypot(site.x - p.x, site.z - p.z) < 16
  // W131/s2: на пути домой единственную кирку запрещал закрытый штрек,
  // а последующий обход тратил её на открытом склоне. С запасной сохраняем резерв.
  const ironOk = () => !nextBastion() || (process.env.ND_NE_STAY === '1' && pearlsNow() >= eyesWant()) ||
    (!!report?.home && have(/^(iron|diamond|netherite)_pickaxe$/) > 0 && !have(/^(wooden|stone|golden)_pickaxe$/))
  // F3/body position is the receipt. A completed RPC may still report "не дошёл".
  const distanceTo = target => state.pos ? Math.hypot(target.x - state.pos.x,
    receipt && typeof target.y === 'number' ? target.y - state.pos.y : 0, target.z - state.pos.z) : Infinity
  const frameDistance = () => report?.home && fromWorld === 'the_nether' && state.pos && Number.isFinite(p.y)
    ? Math.hypot(p.x - state.pos.x, p.y - state.pos.y, p.z - state.pos.z) : Infinity
  const interrupted = r => {
    const stop = tacticalRevision !== fromRevision || r.status === 'interrupted' || r.code === 'TACTICAL' ||
      /^(tactical|damage|low_health|emergency)$/.test(r.by?.type || '')
    if (stop && report) report.interrupted = true
    return stop
  }
  const stairs = async (depth: number) => {
    if (report?.home) return homePortalStairs(p, depth)
    const st = await act('dig_down', { mode: 'stairs', depth, torchEvery: 0, maxFallHp: 0, timeoutSeconds: 90 })
    await refresh()
    return st
  }
  if (fromWorld === 'the_nether' && process.env.ND_NE_ROUTE === '1' && state.pos && Math.hypot(p.x - state.pos.x, p.z - state.pos.z) > range + 2 && !died) {
    const far = Math.hypot(p.x - state.pos.x, p.z - state.pos.z)
    const yKnown = typeof p.y === 'number'
    // p.ry/p.rdy — высота цели только для хода по сетке (точка выхода у крепости, S5d), штрек без сетки её не берёт.
    const r = await act('ne_route', { x: p.x, y: typeof p.ry === 'number' ? p.ry : yKnown ? p.y : 64, z: p.z, r: Math.max(range, 3), dy: typeof p.rdy === 'number' ? p.rdy : yKnown ? 4 : 50, frKeep, ironOk: ironOk(), ...(nearBastion(state.pos, 120) ? { zoneExpo: 14 } : {}), timeoutSeconds: Math.min(1200, Math.round(120 + far * 2.5)) })
    await refresh()
    if (died || dim() !== fromWorld) return false
    if (interrupted(r)) { log('переход прерван — возвращаю управление для нового наблюдения'); return false }
    if (distanceTo(p) <= range + 2) return true
    log(`по сетке не довёл: ${(r.detail && r.detail.why) || r.error || '?'} — дальше штреком`)
  }
  // Без золотой вещи — штреком уже с 16 бл.: поверху пиглины бьют на виду (b11-6-1 14.10: к порталу в 28 бл. поверху — смерть).
  // W17-2b: без единой кирки в рюкзаке nether_tunnel бесполезен (wave15-goal с4: 319с тайм-аут штрека на 0 кирок) — пропускаем сразу к пешему ходу.
  const hasPickForTunnel = have(/^(wooden|stone|iron|diamond|netherite)_pickaxe$/) > 0
  if (fromWorld === 'the_nether' && hasPickForTunnel && state.pos && distanceTo(p) > (sealedFrom ?? (goldOn() ? 60 : 16)) && !died) {
    const far = distanceTo(p)
    const via = netherVia(state.pos, p)
    const knownFloor = receipt && Number.isFinite(p.y)
    const tArgs = () => ({ x: p.x, y: p.y, z: p.z, radius: Math.max(range, knownFloor ? 1 : 5), ...(knownFloor ? { matchY: true } : {}), ...(approachingBastion ? { approachWall: true } : {}), ...(via.length ? { via } : {}), ironOk: ironOk(), timeoutSeconds: Math.min(via.length ? 2700 : 1800, Math.round(120 + far * (via.length ? 3 : 1.6))) })
    let t = await act('nether_tunnel', tArgs())
    await refresh()
    if (died || dim() !== fromWorld) return false
    if (interrupted(t)) { log('штрек прерван — возвращаю управление для нового наблюдения'); return false }
    if (distanceTo(p) <= range + 2) return true
    const td0 = t.detail || {}
    if (!td0.ok && !td0.segs && !td0.dug && process.env.ND_BURROW !== '0') {
      const bw = await act('ne_burrow', { why: 'штрек по Аду не начался' })
      await refresh()
      if (died || dim() !== fromWorld) return false
      if (interrupted(bw)) return false
      if (bw.detail && bw.detail.ok) {
        t = await act('nether_tunnel', tArgs())
        await refresh()
        if (died || dim() !== fromWorld) return false
        if (interrupted(t)) return false
        if (distanceTo(p) <= range + 2) return true
      }
    }
    // S1f: от бастиона — пешком можно (путь уводит от ближнего бастиона), и третий отказ подряд — тоже: стоять у бастиона
    // с «пути нет» дороже риска хода (s1f-FA-5/FB-4: 7 отказов подряд за 5 игр. мин, тело стояло у бастиона, найденного глазами).
    // ND_NE_BASTION_AWAY=0 — прежнее (у бастиона никогда).
    // Прочь — путь тело → цель не подходит к ближнему бастиону ближе, чем тело сейчас (угол с направлением «от бастиона» ≤ 90°).
    const nearB = nearBastion(state.pos)
    const bNear = nearB && state.pos ? (known.bastions || []).reduce((m, b) => !m || Math.hypot(b.x - state.pos.x, b.z - state.pos.z) < Math.hypot(m.x - state.pos.x, m.z - state.pos.z) ? b : m, null) : null
    // W30 (w29-l25-ne-run slot-1@23m): when closed nether_tunnel stops immediately at a cave opening/hoglin
    // with a live pickaxe, dig one 24-block lateral closed tunnel detour perpendicular to the target (away from
    // nearest bastion) instead of refusing 3x in place and walking into a Piglin Brute!
    const stopWhy = String((t.detail && (t.detail.why || t.detail.note)) || t.error || '')
    if (!died && dim() === fromWorld && state.pos && /устье в пещеру|newly visible opening|hoglin/i.test(stopWhy)) {
      const originPos = { x: state.pos.x, y: state.pos.y, z: state.pos.z }
      const ddx = p.x - originPos.x, ddz = p.z - originPos.z
      const dlen = Math.hypot(ddx, ddz) || 1
      let px = -ddz / dlen, pz = ddx / dlen
      if (bNear) {
        const awayX = originPos.x - bNear.x, awayZ = originPos.z - bNear.z
        if (px * awayX + pz * awayZ < 0) { px = -px; pz = -pz }
      }
      const sideTarget = { x: Math.round(originPos.x + px * 24), y: Math.round(originPos.y), z: Math.round(originPos.z + pz * 24) }
      log(`штрек упёрся в проём (${stopWhy}) — обходной закрытый штрек на 24 бл. к ${sideTarget.x},${sideTarget.z}`)
      const sideRes = await act('nether_tunnel', { x: sideTarget.x, y: sideTarget.y, z: sideTarget.z, radius: 4, ironOk: ironOk(), timeoutSeconds: 180 })
      await refresh()
      if (died || dim() !== fromWorld) return false
      if (interrupted(sideRes)) { log('обходной штрек прерван — возвращаю управление для нового наблюдения'); return false }
      const movedSide = state.pos ? Math.hypot(state.pos.x - originPos.x, state.pos.z - originPos.z) : 0
      if (movedSide >= 6) {
        t = await act('nether_tunnel', tArgs())
        await refresh()
        if (died || dim() !== fromWorld) return false
        if (interrupted(t)) { log('штрек прерван — возвращаю управление для нового наблюдения'); return false }
        if (distanceTo(p) <= range + 2) return true
      }
    }
    const awayDir = !!bNear && (p.x - state.pos.x) * (state.pos.x - bNear.x) + (p.z - state.pos.z) * (state.pos.z - bNear.z) >= 0
    const awayOk = process.env.ND_NE_BASTION_AWAY !== '0' && nearB && !!state.pos && (awayDir || ++bastionWalkRefusals >= 3)
    if (awayOk) { bastionWalkRefusals = 0; log(`штрек по Аду не довёл у бастиона — пешком (${awayDir ? 'прочь от бастиона' : 'третий отказ подряд'})`) }
    else if (nearB) { log(`штрек по Аду не довёл: ${(t.detail && t.detail.why) || t.error || '?'} — у бастиона пешком не иду`); return false }
    // Бастион глазами (S5e 07.10, честно: видимые блоки бастиона из памяти глаз, бруты — видимые/слышимые): пешком мимо него не идти
    // (s5e-M-3: штрек «пути нет» в 70 бл. от точки выхода → goto сквозь бастион → «slain by Piglin Brute» за 16 игр. с).
    // ND_NE_BASTION_EYES=0 — прежнее.
    if (!awayOk && process.env.ND_NE_BASTION_EYES !== '0') {
      const sb = await act('perceive', { mode: 'seen', re: '^(gilded_blackstone|polished_blackstone_bricks|cracked_polished_blackstone_bricks|chiseled_polished_blackstone)$', max: 1, maxDist: 40 })
      const en = await act('perceive', { mode: 'entities', radius: 32 })
      const brute = ((en.detail && en.detail.entities) || []).some(e => e && /piglin_brute/.test(e.name || e.kind || ''))
      const seenB = ((sb.detail && sb.detail.seen) || []).length > 0
      if (brute || seenB) { log(`штрек по Аду не довёл: ${(td0.why) || t.error || '?'} — рядом бастион (${brute ? 'брут' : 'блоки бастиона'}), пешком не иду`); return false }
    }
    log(`штрек по Аду не довёл: ${(t.detail && t.detail.why) || t.error || '?'} — дальше пешком`)
  }
  const detour = [0, 0.5, -0.5, 1.0, -1.0, 1.5, -1.5]
  // W30 (w29-l25-ne-run slot-4) + W42 (w41-l25-ne-run slot-1@24..60m): persist detour angle across calls
  // within 12 bl. of the same dead-end pocket (catches 8-bl. x=-23 <-> x=-15 tunnel oscillation!).
  const sameDetourSpot = fromWorld === 'the_nether' && !!netherDetourState && !!state.pos &&
    Math.hypot(state.pos.x - netherDetourState.x, state.pos.y - netherDetourState.y, state.pos.z - netherDetourState.z) <= 12 &&
    Math.hypot(p.x - netherDetourState.tx, p.z - netherDetourState.tz) <= 6
  let turn = sameDetourSpot ? netherDetourState.offset : 0
  if (!sameDetourSpot && fromWorld === 'the_nether') netherDetourState = null
  // S1f (вслепую, без сетки): в Аду отрезки по 32, а не 64 — длинная цель в изрезанном рельефе Ада «Took to long to decide path»
  // (s1f-E1-1: к бастиону в 59 бл. 6 goto по 120 с — «не дошёл», 15 мин у бастиона). ND_NE_LEG=64 — прежнее.
  const LEG = fromWorld === 'the_nether' ? Math.max(16, Number(process.env.ND_NE_LEG) || 32) : 64
  let surfaceTried = false
  let netherZeroStalls = 0
  let netherGoalStalls = 0
  let netherEscapeTried = false
  let bestGoalDist = fromWorld === 'the_nether' && state.pos ? Math.hypot(p.x - state.pos.x, p.z - state.pos.z) : Infinity
  let netherAnchor = fromWorld === 'the_nether' && state.pos ? { x: state.pos.x, y: state.pos.y, z: state.pos.z } : null
  for (let k = 0; k < Math.round(12 * 64 / LEG) && !died; k++) {
    await refresh()
    if (died || dim() !== fromWorld || tacticalRevision !== fromRevision) return false
    if (!have(/_pickaxe$/)) await ensurePick()
    const dx = p.x - state.pos.x
    const dz = p.z - state.pos.z
    const far = Math.hypot(dx, dz)
    const yClose = fromWorld !== 'the_nether' || typeof p.y !== 'number' || Math.abs(p.y - state.pos.y) <= 10
    // When the caller requested a broad 3D approach, its precise last leg owns the
    // remaining height. With an XZ-only receipt, keep the separate floor check.
    if (distanceTo(p) <= range + 2 && (receipt || yClose)) return true
    if (dim() === 'overworld') {
      await sense()
      if (far > 24 && !sit.surface && !surfaceTried && typeof p.y !== 'number') {
        surfaceTried = true
        // Spend at most the remaining open-ground running time on getting out. A failed
        // climb still leaves the cave route available instead of becoming a resource gate.
        const seconds = Math.min(120, Math.max(10, Math.ceil(far / require('../src/hopgoto').RUN)))
        log(`наземная дорога ${Math.round(far)} бл. из-под крыши — выход до ${seconds}с, затем путь`)
        const up = await act('surface', { timeoutSeconds: seconds, preferPillar: true })
        if (died || interrupted(up)) return false
        k--; continue // re-observe the new position, including a partial climb or a dimension change
      }
      if (sit.night && sit.surface) await nightGuard()
      if (died) return false
    }
    let leg
    if (far > LEG + 8 || turn) {
      const a = Math.atan2(dz, dx) + detour[turn % detour.length]
      const step = Math.min(LEG, far)
      leg = { x: Math.round(state.pos.x + Math.cos(a) * step), z: Math.round(state.pos.z + Math.sin(a) * step) }
    } else leg = { x: p.x, z: p.z }
    const direct = far <= LEG + 8 && !turn
    // W34 (#316, w33-l3-fullrun slot-1@114m): directly above Nether portal (horiz<=16, dy>12) —
    // goto(descent:false) cannot descend 71 blocks through solid netherrack; use safe stairs/shaft descent instead!
    if (fromWorld === 'the_nether' && typeof p.y === 'number' && far <= 16 && state.pos.y - p.y > 12 &&
        have(/_pickaxe$/) > 0 && !sit.inLava && !sit.onFire) {
      const beforeY = state.pos.y
      const downAmt = Math.min(16, Math.max(4, Math.round(state.pos.y - p.y - 2)))
      log(`цель в Аду ниже на ${Math.round(state.pos.y - p.y)} бл. (гориз. ${Math.round(far)} бл.) — безопасный спуск ступенями`)
      const st = await stairs(downAmt)
      if (died || dim() !== fromWorld || interrupted(st)) return false
      if (state.pos.y < beforeY - (report?.home ? 0 : 1)) { turn = 0; continue }
      const sh = await act('tunnel', { direction: 'down', length: Math.min(24, downAmt), timeoutSeconds: 90 })
      await refresh()
      if (died || dim() !== fromWorld || interrupted(sh)) return false
      if (state.pos.y < beforeY - 1) { turn = 0; continue }
    }
    // В Аду — без быстрого спуска со скалы (S1d s1d-G21-2: descent «ledges → no_ledge, down 25» — в лавовое море, смерть).
    const beforeDistance = receipt ? distanceTo(p) : 0
    const keepSurface = dim() === 'overworld' && (typeof p.y !== 'number' || (sit.surface && p.y >= 55))
    // W128/s29: в радиусе поиска рамы (nether/enter) обычному пути даём одну попытку
    // по цене перехода. Оставляем проверку выхода из укрытия и памяти о брутах в goto.
    const homeDistance = frameDistance()
    const nearFrame = homeDistance <= 16 && !sit.inLava && !sit.onFire && (state.tactics?.threatLevel ?? 0) < 2
    const gotoTimeout = nearFrame
      ? Math.ceil(require('../src/campaign/nether-pause').exitChoice({ homeDistance, obsidian: have('obsidian'), lighter: !!lighter() }).walkSeconds)
      : fromWorld === 'the_nether' && (!have(/_pickaxe$/) || turn >= 2) ? 45 : 120
    const r = await act('goto', { x: leg.x, ...(direct && typeof p.y === 'number' ? { y: p.y } : {}), z: leg.z, range: direct ? range : Math.min(range, 8), timeoutSeconds: gotoTimeout, ...(dim() === 'the_nether' ? { descent: false, ...(approachingBastion ? { ironOk: false } : {}) } : keepSurface ? { surface: true } : {}) })
    if (report && r.code === 'BRUTE_MEMORY_REPLAN' && state.pos) report.bruteAt = { ...state.pos }
    if (interrupted(r)) {
      if (fromWorld === 'the_nether' && state.pos) {
        netherDetourState = { x: state.pos.x, y: state.pos.y, z: state.pos.z, tx: p.x, tz: p.z, offset: (turn + 1) % detour.length }
      }
      log('ход прерван — возвращаю управление для нового наблюдения'); return false
    }
    if (nearFrame) {
      await refresh()
      if (died || dim() !== fromWorld || tacticalRevision !== fromRevision || report?.bruteAt) return false
      if (frameDistance() <= 16) return frameDistance() <= range + 2
    }
    if (receipt) {
      await refresh()
      if (died || dim() !== fromWorld || tacticalRevision !== fromRevision) return false
      const target = direct && typeof p.y === 'number' ? { ...leg, y: p.y } : leg
      const arrived = distanceTo(target) <= (direct ? range : Math.min(range, 8)) + 2
      const nearer = distanceTo(p) < beforeDistance
      turn = r.status === 'done' && arrived && nearer ? 0 : turn + 1
      if (r.status === 'done' && (!arrived || !nearer)) log('ход завершён без достижения отрезка или приближения к цели — следующий обход')
    } else turn = r.status === 'done' ? 0 : turn + 1
    // W17-2b + W42 (w41-l25-ne-run slot-1@24..60m, 36m ReturnHomeForSupply dead-end oscillation):
    // Track goal-distance progress (not just step movement, which reset on x=-23 <-> x=-15 inside a dead-end tunnel!).
    // On 2 stalled Nether legs: back out of dead-end (walkOnly reverse/lateral with 0 picks) or descend/tunnel with pick.
    // On 3 stalled legs without nearing goal: exit cleanly with rotated netherDetourState instead of 36m goto:FAILED!
    if (fromWorld === 'the_nether' && state.pos && netherAnchor) {
      const movedFromAnchor = Math.hypot(state.pos.x - netherAnchor.x, state.pos.y - netherAnchor.y, state.pos.z - netherAnchor.z)
      const curGoalDist = Math.hypot(p.x - state.pos.x, p.z - state.pos.z)
      const legFailed = r.status !== 'done' || /застрял|не дошёл|No path|голыми руками/i.test(String(r.error || r.detail?.stopped || ''))
      if (curGoalDist <= bestGoalDist - 6) {
        bestGoalDist = curGoalDist
        netherGoalStalls = 0
        netherEscapeTried = false
      } else if (legFailed) {
        netherGoalStalls++
        if (netherGoalStalls >= 2 && !netherEscapeTried) {
          netherEscapeTried = true
          const trapPos = { x: state.pos.x, y: state.pos.y, z: state.pos.z }
          const baseHeading = Math.atan2(p.z - trapPos.z, p.x - trapPos.x)
          if (!have(/_pickaxe$/)) {
            const canBuildLocalExit = have('obsidian') >= 10 && typeof lighter === 'function' && !!lighter()
            const deadEndWall = movedFromAnchor >= 2 || /голыми руками не ломается|dig-flag|застрял на air у netherrack/i.test(String(r.error || r.detail?.stopped || ''))
            if (!canBuildLocalExit && deadEndWall) {
              log(`ход по Аду без кирки упёрся в тупик (${Math.round(curGoalDist)} бл. до цели) — выхожу назад/вбок из тупика`)
              for (const angOff of [Math.PI, 2.35, -2.35, Math.PI / 2, -Math.PI / 2]) {
                if (died || dim() !== fromWorld) return false
                const ea = baseHeading + angOff
                const er = await act('goto', {
                  x: Math.round(trapPos.x + Math.cos(ea) * 24),
                  z: Math.round(trapPos.z + Math.sin(ea) * 24),
                  range: 4,
                  timeoutSeconds: 30,
                  descent: false,
                  walkOnly: true
                })
                if (interrupted(er)) return false
                await refresh()
                if (died || dim() !== fromWorld) return false
                const escapedDist = state.pos ? Math.hypot(state.pos.x - trapPos.x, state.pos.z - trapPos.z) : 0
                if (escapedDist >= 10) {
                  log(`вышел из тупика в Аду (+${Math.round(escapedDist)} бл.) — пробую обход к цели с открытой позиции`)
                  netherGoalStalls = 0
                  netherZeroStalls = 0
                  netherAnchor = { x: state.pos.x, y: state.pos.y, z: state.pos.z }
                  turn = 1
                  break
                }
              }
              if (netherGoalStalls === 0) continue
            }
          } else if (typeof p.y === 'number' && state.pos.y - p.y > 10 && !sit.inLava && !sit.onFire) {
            const beforeY = state.pos.y
            const downAmt = Math.min(16, Math.max(4, Math.round(state.pos.y - p.y - 2)))
            log(`ход по Аду застрял на Δy=+${Math.round(state.pos.y - p.y)} бл. — спускаюсь ступенями к уровню цели`)
            const st = await stairs(downAmt)
            if (died || dim() !== fromWorld || interrupted(st)) return false
            if (state.pos.y < beforeY - (report?.home ? 0 : 1)) {
              netherGoalStalls = 0
              netherZeroStalls = 0
              netherAnchor = { x: state.pos.x, y: state.pos.y, z: state.pos.z }
              turn = 0
              continue
            }
          } else if (!sit.inLava && !sit.onFire) {
            log(`ход по Аду с киркой упёрся в преграду (${Math.round(curGoalDist)} бл.) — пробиваю закрытый штрек`)
            const tr = await act('nether_tunnel', {
              x: p.x,
              y: typeof p.y === 'number' ? p.y : Math.round(state.pos.y),
              z: p.z,
              radius: Math.max(4, range),
              ironOk: ironOk(),
              timeoutSeconds: 120
            })
            await refresh()
            if (died || dim() !== fromWorld || interrupted(tr)) return false
            if (distanceTo(p) <= range + 2 && (typeof p.y !== 'number' || Math.abs(p.y - state.pos.y) <= 10)) return true
            const newDist = Math.hypot(p.x - state.pos.x, p.z - state.pos.z)
            if (newDist <= bestGoalDist - 6) {
              bestGoalDist = newDist
              netherGoalStalls = 0
              netherZeroStalls = 0
              netherAnchor = { x: state.pos.x, y: state.pos.y, z: state.pos.z }
              turn = 0
              continue
            }
          }
        }
        if (netherGoalStalls >= 3) {
          netherDetourState = { x: state.pos.x, y: state.pos.y, z: state.pos.z, tx: p.x, tz: p.z, offset: (turn + 1) % detour.length }
          log(`ход по Аду без приближения к цели (${netherGoalStalls}× отказов на ~${Math.round(curGoalDist)} бл.) — прерываю серию goto`)
          return false
        }
      }
      if (movedFromAnchor >= 2) {
        netherAnchor = { x: state.pos.x, y: state.pos.y, z: state.pos.z }
        netherZeroStalls = 0
        if (movedFromAnchor >= 8 && curGoalDist <= bestGoalDist - 6) netherDetourState = null
      } else if (legFailed) {
        netherZeroStalls++
        if (netherZeroStalls >= 3) {
          netherDetourState = { x: state.pos.x, y: state.pos.y, z: state.pos.z, tx: p.x, tz: p.z, offset: (turn + 1) % detour.length }
          log(`ход по Аду застрял в одной точке (${netherZeroStalls}× без сдвига) — прерываю серию goto`)
          return false
        }
      }
    }
    if (turn >= detour.length) {
      // W125/s17: с предпоследнего угла до конца списка всего два отказа.
      // Счётчик трёх отказов не успевает обновить курсор, и следующие вызовы повторяют ту же пару.
      if (fromWorld === 'the_nether') netherDetourState = null
      return false
    }
  }
  return false
}

async function buildLocalExitPortal (): Promise<boolean> {
  if (dim() !== 'the_nether' || died || have('obsidian') < 10 || !lighter()) return false
  const shifts: Array<[number, number]> = [[0, 0], [8, 0], [-8, 0], [0, 8]]
  let standing = 0, stay = false
  for (let attempt = 0; attempt < 3 && dim() === 'the_nether' && !died; attempt++) {
    if (attempt > 0 && state.pos && !stay) {
      const [dx, dz] = shifts[attempt]
      log(`обратный портал: площадка не подошла — сдвигаюсь на ${dx},${dz} бл. (${attempt}/2)`)
      await act('goto', { x: Math.round(state.pos.x + dx), z: Math.round(state.pos.z + dz), range: 3, timeoutSeconds: 30, descent: false })
      await refresh()
      if (dim() !== 'the_nether' || died) return dim() === 'overworld'
    }
    const b = await act('portal', { radius: attempt === 0 ? 4 : 8, timeoutSeconds: 150 })
    await refresh()
    if (dim() !== 'the_nether') return dim() === 'overworld'
    if (!died && b.detail && b.detail.lit) {
      await act('portal', { mode: 'enter', anyPortal: true, timeoutSeconds: 60 })
      await refresh()
      if (dim() !== 'the_nether') return dim() === 'overworld'
    }
    const why = String(b.detail?.stopped || b.error || '')
    const nowStanding = b.detail?.frame?.standing ?? 0
    stay = nowStanding > standing
    standing = nowStanding
    if (!/Места под раму нет|Не расчистил|рама неполная/i.test(why)) break
  }
  return dim() === 'overworld'
}

let lastSpawnerExit: { at: number; pos: { x: number; y: number; z: number } } | null = null
const carriedExitEyes = () => have('ender_eye') + Math.min(have('ender_pearl'), have('blaze_powder') + 2 * have('blaze_rod'))
async function leaveBlazeFire () {
  const p = state.pos
  const target = known.netherPortal
  const threat = (sit.fight?.order || []).some(e => e?.name === 'blaze') ||
    (state.tactics?.state?.enemies || []).some(e => e?.kind === 'blaze' && e.threatening)
  if (process.env.ND_BLZ_RETRACE === '1' && dim() === 'the_nether' && p && target && threat && carriedExitEyes() >= Math.min(eyesWant(), EYES_NEED) && !sit.inLava && (state.health ?? 20) >= 10 &&
      Math.hypot(target.x - p.x, target.z - p.z) > 16 && (!lastSpawnerExit || gameClock.now() - lastSpawnerExit.at > 15000 ||
        Math.hypot(p.x - lastSpawnerExit.pos.x, p.y - lastSpawnerExit.pos.y, p.z - lastSpawnerExit.pos.z) >= 6)) {
    lastSpawnerExit = { at: gameClock.now(), pos: { ...p } }
    const scale = 14 / Math.hypot(target.x - p.x, target.z - p.z)
    await act('flee', { portalTrail: true, frameEyes: EYES_NEED, timeoutSeconds: 12, safeDist: 18,
      toward: [{ x: p.x + (target.x - p.x) * scale, z: p.z + (target.z - p.z) * scale }], reason: 'добыча собрана — отхожу от ифритов к своему следу' })
    await refresh()
    return !!state.pos && Math.hypot(state.pos.x - p.x, state.pos.y - p.y, state.pos.z - p.z) >= 4
  }
  return false
}
async function returnFromNether () {
  if (dim() !== 'the_nether') return dim() === 'overworld'
  // act → rest может снова запросить возврат между двумя шагами уже начатого пути.
  if (returningFromNether) return false
  setReturningFromNether(true)
  try { return await walkHomeFromNether() } finally { setReturningFromNether(false) }
}
async function walkHomeFromNether () {
  await unclutter()
  await leaveBlazeFire()
  if (died || dim() !== 'the_nether') return !died && dim() === 'overworld'
  if (carriedExitEyes() >= Math.min(eyesWant(), EYES_NEED) && !sit.inLava && !sit.onFire && have('ender_eye') < EYES_NEED &&
      have('ender_pearl') > 0 && have('blaze_powder') + have('blaze_rod') > 0) {
    await stageRun('eyes')()
    if (died || dim() !== 'the_nether') return !died && dim() === 'overworld'
  }
  // «портал (ад)» не записан (вход прерван тактикой) — портал прибытия рядом с x/8, z/8 портала верхнего мира: туда,
  // а там portal enter сам найдёт горящий в 16 бл. (s1-post08 06.10: 10 очей, «ПЕРЕХОДА НЕТ» в 150 бл. от портала).
  const home = known.netherPortal || (known.portal && Number.isFinite(known.portal.x) ? { x: Math.round(known.portal.x / 8), z: Math.round(known.portal.z / 8) } : null)
  if (!known.netherPortal && home) log(`«портал (ад)» в памяти нет — иду к ${home.x},${home.z} (портал верхнего мира / 8)`)
  // S1e: далеко до своего портала, а обсидиан и огниво при себе — новый портал на месте дешевле пешего хода по Аду (цена, nether-pause.exitChoice).
  if (home && state.pos && process.env.ND_EXIT_LOCAL !== '0') {
    const dy = Number.isFinite(home.y) && Number.isFinite(state.pos.y) ? home.y - state.pos.y : 0
    const ch = require('../src/campaign/nether-pause').exitChoice({ homeDistance: Math.hypot(home.x - state.pos.x, dy, home.z - state.pos.z), obsidian: have('obsidian'), lighter: !!lighter() })
    log(`выход: ${ch.why}`)
    if (ch.build) {
      if (await buildLocalExitPortal()) return true
      log('новый портал на месте не вывел — к своему')
    }
  }
  // Без кирки закрытый штрек недоступен. Своим путём можно вернуться за инструментом и до первой добычи.
  if (process.env.ND_BLZ_RETRACE === '1' && known.netherPortal && state.pos &&
      (!have(/_pickaxe$/) || have(/^(blaze_rod|blaze_powder|ender_pearl|ender_eye)$/) > 0) && Math.hypot(home.x - state.pos.x, home.z - state.pos.z) > 16) {
    let remaining = Infinity
    while (!died && dim() === 'the_nether') {
      const trail = await act('fortress', { mode: 'retrace', timeoutSeconds: 150 })
      await refresh()
      if (died || dim() !== 'the_nether') return !died && dim() === 'overworld'
      const d = trail.detail
      log(`возврат по своему следу: ${d?.far0 ?? '?'} → ${d?.far ?? '?'} бл., отрезков ${d?.legs ?? 0}`)
      if (trail.status === 'interrupted' || trail.code === 'TACTICAL') return false
      if (!d || d.ok || d.why || !(d.followed > 0 && d.remaining > 0 && d.remaining < remaining)) break
      remaining = d.remaining
    }
  }
  const approach: TravelReport = { home: true }
  const walkRevision = tacticalRevision
  const reached = home ? await goToward(home, 4, 1, null, approach) : true
  if (dim() !== 'the_nether') return dim() === 'overworld'
  if (died || approach.interrupted || tacticalRevision !== walkRevision) return false
  // W34 (#316, w33-l3-fullrun slot-1@114m): if bot is standing directly above the Nether portal
  // (horiz <= 16, botY - portalY > 12), descend in controlled lava/void-safe stages before portal enter!
  if (home && typeof home.y === 'number' && state.pos && !died && !sit.inLava && !sit.onFire &&
      Math.hypot(home.x - state.pos.x, home.z - state.pos.z) <= 16 && state.pos.y - home.y > 12 && have(/_pickaxe$/) > 0) {
    log(`портал (ад) под ногами (${home.x},${home.y},${home.z}, Δy=${Math.round(state.pos.y - home.y)}) — спускаюсь поэтапно`)
    for (let step = 0; step < 4 && !died && dim() === 'the_nether' && state.pos && state.pos.y - home.y > 10; step++) {
      const beforeY = state.pos.y
      const down = Math.min(16, Math.max(4, Math.round(state.pos.y - home.y - 2)))
      const st = await homePortalStairs(home, down)
      if (dim() !== 'the_nether') return dim() === 'overworld'
      if (died || tacticalRevision !== walkRevision || st.status === 'interrupted' || st.code === 'TACTICAL') return false
      if (state.pos.y < beforeY) continue
      const sh = await act('tunnel', { direction: 'down', length: Math.min(24, down), timeoutSeconds: 90 })
      await refresh()
      if (dim() !== 'the_nether') return dim() === 'overworld'
      if (died || tacticalRevision !== walkRevision || sh.status === 'interrupted' || sh.code === 'TACTICAL') return false
      if (state.pos.y >= beforeY - 1) break
    }
    if (dim() !== 'the_nether') return dim() === 'overworld'
  }
  // Портал близко (≤ 64 бл.), а ход не довёл — у portal enter свой подход: отрезками и ступенями штрека вверх к раме
  // (nether.walkToward: «подъём к цели»). goto не поднимается в Аду без столба (b6-6-1 14.10: портал на 37 бл. выше в 24 бл. —
  // «pathfinder закончил путь» ×7 и «домой не вышло» по кругу).
  const homeNear = !!home && !!state.pos && Math.hypot(home.x - state.pos.x, home.z - state.pos.z) <= 64
  // The native goto priced the exit from this shelter against remembered brutes. A new
  // portal action would otherwise repeat that same exposed walk with no such receipt.
  const heldByBrute = approach.bruteAt && state.pos && Math.hypot(state.pos.x - approach.bruteAt.x,
    state.pos.y - approach.bruteAt.y, state.pos.z - approach.bruteAt.z) <= 12
  if (!reached && homeNear && !died && !heldByBrute && !sit.inLava && !sit.onFire && (state.tactics?.threatLevel ?? 0) < 2) {
    log('ход к порталу не довёл — подход самого портала (ступенями к раме)')
    await act('portal', { mode: 'enter', timeoutSeconds: 180 })
    return dim() === 'overworld'
  }
  // W17-3c: путь к домашнему порталу не прошёл, но есть 10 обсидиана + огниво/огненный заряд — строим обратный портал на месте.
  if (!reached && have('obsidian') >= 10 && lighter() && !died) {
    log('путь к домашнему порталу закрыт, но есть обсидиан и огонь — строю обратный портал здесь')
    if (await buildLocalExitPortal()) return true
  }
  if (!reached) { log('безопасный путь к порталу не пройден — переход пешком не запускаю'); return false }
  await act('portal', { mode: 'enter', timeoutSeconds: 120 })
  return dim() === 'overworld'
}

export { homeLeash, walkAway, awayFrom, netherVia, goToward, buildLocalExitPortal, carriedExitEyes, leaveBlazeFire, returnFromNether }

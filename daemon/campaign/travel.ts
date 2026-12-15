'use strict'
// Переходы: отход от точки, путь к цели поверху, возврат из Ада.
import { EYES_NEED } from './flags'
import { stage, tacticalRevision, state, sit, hunting, died, known, heading, setHeading, returningFromNether, setReturningFromNether } from './state'
import { log } from './log'
import { have, dim, portalFar, nearBastion, fillerCount, goldOn, lighter, pearlsNow, FOOD, fireResReady } from './queries'
import { sense, refresh } from './observe'
import { eyesWant, nextBastion } from './nether-plan'
import { act } from './act'
import { nightGuard } from './guards'
import { unclutter, ensurePick } from './kit'
import { stageRun } from './stages/table'
import { toSurface } from './underground'
import { tryNetherPickRecovery } from './nether-trip'
import { pickCraftable } from '../src/campaign/nether-supply'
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
  // W160 (w159-l3-fullrun s2@60.6m: hp=2 died to fall on food walkAway goto): disable sprint/jump/descent at hp <= 4.
  const lowHpWalk = (state.health ?? 20) <= 4 ? { sprint: false, sprintJump: false, descent: false } : {}
  const r = await act('goto', { x, y: targetY, z, range: 4, timeoutSeconds: Math.max(30, Math.round(dist * 1.5)), surface: 'strict', ...lowHpWalk })
  // Поверху пути нет ни в одну сторону (берег, остров: s8c-b-v1-2 — 8 мин «No path» с одной клетки за брёвнами) — тот же отход
  // обычным goto (вплавь, через холм), не стоять на месте. ND_WALK_LOOSE=0 — прежнее.
  if (r.status !== 'done' && /No path|нечем строить/i.test(String(r.error || '')) && process.env.ND_WALK_LOOSE !== '0' && !died) {
    // Из ямы не вылезти — «нечем строить» (s8c-c-v1-2: яма без кирки и блоков, 8 мин на месте): земля/песок рукой — блоки на ступень.
    if (/нечем строить/.test(String(r.error || '')) && fillerCount() < 4) await act('mine', { block: 'dirt,grass_block,coarse_dirt,podzol,rooted_dirt,sand,red_sand,gravel,mud,clay', count: 6, radius: 8, timeoutSeconds: 40 })
    return act('goto', { x, y: targetY, z, range: 4, timeoutSeconds: Math.max(30, Math.round(dist * 1.5)), surface: targetY === undefined ? undefined : 'strict', ...lowHpWalk })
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
  const lowHpAway = (state.health ?? 20) <= 4 ? { sprint: false, sprintJump: false, descent: false } : {}
  return act('goto', { x: Math.round(state.pos.x + dx * dist), z: Math.round(state.pos.z + dz * dist), range: 4, timeoutSeconds: 60, surface: 'strict', ...lowHpAway })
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
interface TravelReport { bruteAt?: { x: number; y: number; z: number }; home?: boolean; interrupted?: boolean; supplyBlocked?: boolean }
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
  // Один запрос до портала. Поиск разворотов и достижение промежуточных
  // точек принадлежат Nav. Снабжение пересматриваем по результату всего пути.
  if (fromWorld === 'the_nether' && report?.home && process.env.ND_USE_NAV === '1') {
    if (died || !state.pos) return false
    const r = await act('goto', { x: p.x, y: p.y, z: p.z, range, viaTrail: true,
      descent: false, maxFallHp: 0, ironOk: ironOk(), timeoutSeconds: 150 })
    await refresh()
    if (died || dim() !== fromWorld || interrupted(r) || !state.pos || r.status !== 'done' || !r.detail?.arrived) return false
    return Math.hypot(p.x - state.pos.x, p.z - state.pos.z) <= range &&
      (!Number.isFinite(p.y) || Math.abs(p.y - state.pos.y) <= range)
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
  // W166 (w165-l3 s1@56.6м: ReturnHomeForSupply с 0 еды, сытостью 6, без FR на 38 бл. от портала пошёл открытым goto
  // и сгорел на 15,75,5, имея iron_pickaxe 79 ударов!): на пути домой в уязвимом состоянии (голод<=10, хп<=14 или 0 еды без FR)
  // закрытый штрек включается с 16 бл., как без брони.
  // W17-2b: без единой кирки в рюкзаке nether_tunnel бесполезен (wave15-goal с4: 319с тайм-аут штрека на 0 кирок) — пропускаем сразу к пешему ходу.
  const hasPickForTunnel = have(/^(wooden|stone|iron|diamond|netherite)_pickaxe$/) > 0
  let outerBastionWalk = false
  const tunnelMinDist = () => {
    if (sealedFrom != null) return sealedFrom
    const hasGold = typeof goldOn === 'function' && goldOn()
    // W192 (w191-l3 s3@49.7м: hp=4, 0 золотой брони, 3 кирки в 8 бл. от портала → пошёл открытым goto в пиглинов!):
    // при ранении (hp<=8) или без золотой брони при hp<=14 на пути домой с киркой роем закрытый штрек уже с 4 бл.!
    if (report?.home && ((state.health ?? 20) <= 8 || (!hasGold && (state.health ?? 20) <= 14))) return 4
    const homeVulnerable = !!report?.home && ((state.food ?? 20) <= 10 || (state.health ?? 20) <= 14 ||
      (typeof FOOD !== 'undefined' && have(FOOD) === 0 && !(typeof fireResReady === 'function' && fireResReady())))
    return hasGold && !homeVulnerable ? 60 : 16
  }
  if (fromWorld === 'the_nether' && hasPickForTunnel && state.pos && distanceTo(p) > tunnelMinDist() && !died) {
    const far = distanceTo(p)
    const via = netherVia(state.pos, p)
    const knownFloor = receipt && Number.isFinite(p.y)
    const tArgs = () => ({ x: p.x, y: p.y, z: p.z, radius: Math.max(range, knownFloor ? 1 : 5), ...(knownFloor ? { matchY: true } : {}), ...(approachingBastion ? { approachWall: true } : {}), ...(via.length ? { via } : {}), ironOk: ironOk(), timeoutSeconds: Math.min(via.length ? 2700 : 1800, Math.round(120 + far * (via.length ? 3 : 1.6))) })
    let t = await act('nether_tunnel', tArgs())
    await refresh()
    if (died || dim() !== fromWorld) return false
    if (interrupted(t)) { log('штрек прерван — возвращаю управление для нового наблюдения'); return false }
    if (distanceTo(p) <= range + 2) return true
    // W173 (w172-l3 s1@51..56м, w172-l25 s2@37м): при исчерпании расходных каменных кирок (BASTION_SEARCH_SUPPLY)
    // немедленно выходим для докрафта каменной кирки на месте, не сжигая ещё 5 провальных goto/nether_tunnel!
    const tSupplyWhy = String((t.detail && (t.detail.why || t.detail.note)) || t.error || '')
    if (/BASTION_SEARCH_SUPPLY/.test(tSupplyWhy)) {
      if (report?.home) {
        report.supplyBlocked = true
        log('штрек домой встал без расходной кирки (BASTION_SEARCH_SUPPLY) — пробую пеший обход к порталу')
      } else {
        log('штрек к бастиону встал без расходной кирки (BASTION_SEARCH_SUPPLY) — выхожу на докрафт каменной кирки')
        return false
      }
    }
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
    const minBastionDist = bNear && state.pos ? Math.hypot(bNear.x - state.pos.x, bNear.z - state.pos.z) : Infinity
    // W174 (w173-l25 s1@19м 77 бл., w173-l3 s1@140м 139 бл.): nearBastion по умолчанию 100 бл.!
    // В золотой броне на открытом уступе далеко от бастиона (>48 бл., вне зоны брутов) отказ «у бастиона пешком не иду»
    // запирал бота в 77–139 бл. от цели и вешал bastion() на «до бастиона не дошёл». Разрешаем безопасный пеший подход
    // только ДО внешнего периметра (>48 бл.), не заходя пешком в зону брутов (<48 бл.)!
    const farOuterBastionRidge = approachingBastion && typeof goldOn === 'function' && goldOn() && minBastionDist > 48 &&
      have(/^(iron|diamond|netherite)_pickaxe$/) > 0 && (state.health ?? 20) >= 16 && !sit.onFire && !sit.inLava && (sit.foes ?? 0) === 0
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
      const sideRes = await act('nether_tunnel', { x: sideTarget.x, y: sideTarget.y, z: sideTarget.z, radius: 4, cover: true, ironOk: ironOk(), timeoutSeconds: 180 })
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
    const awayOk = process.env.ND_NE_BASTION_AWAY !== '0' && nearB && !!state.pos && (awayDir || farOuterBastionRidge || ++bastionWalkRefusals >= 3)
    if (awayOk && farOuterBastionRidge && !awayDir) outerBastionWalk = true
    if (awayOk) { bastionWalkRefusals = 0; log(`штрек по Аду не довёл у бастиона — пешком (${awayDir ? 'прочь от бастиона' : farOuterBastionRidge ? `внешний подход с ${Math.round(minBastionDist)} бл. (>48 бл.) в золотой броне` : 'третий отказ подряд'})`) }
    else if (nearB) { log(`штрек по Аду не довёл: ${(t.detail && t.detail.why) || t.error || '?'} — у бастиона пешком не иду`); return false }
    // Бастион глазами (S5e 07.10, честно: видимые блоки бастиона из памяти глаз, бруты — видимые/слышимые): пешком мимо него не идти
    // (s5e-M-3: штрек «пути нет» в 70 бл. от точки выхода → goto сквозь бастион → «slain by Piglin Brute» за 16 игр. с).
    // ND_NE_BASTION_EYES=0 — прежнее.
    if ((!awayOk || farOuterBastionRidge) && process.env.ND_NE_BASTION_EYES !== '0') {
      const sb = await act('perceive', { mode: 'seen', re: '^(gilded_blackstone|polished_blackstone_bricks|cracked_polished_blackstone_bricks|chiseled_polished_blackstone)$', max: 1, maxDist: 40 })
      const en = await act('perceive', { mode: 'entities', radius: 32 })
      const brute = ((en.detail && en.detail.entities) || []).some(e => e && /piglin_brute/.test(e.name || e.kind || ''))
      const seenB = ((sb.detail && sb.detail.seen) || []).length > 0
      if (brute || (seenB && !farOuterBastionRidge)) { log(`штрек по Аду не довёл: ${(td0.why) || t.error || '?'} — рядом бастион (${brute ? 'брут' : 'блоки бастиона'}), пешком не иду`); return false }
    }
    // W187 (w186-l25 s3@36.1м: ReturnHomeForSupply на hp=11 без FR упёрся в «устье в пещеру (проёмов 7)»
    // на y=79 у крепости и пошёл открытым goto под ифритами → hp 11→4→DIED):
    // раненому (hp<=12) без огнестойкости не выходить в открытый пеший марш из проёма — сперва спуститься на 4 вниз
    // под линию огня и повторить закрытый штрек домой!
    if (report?.home && !died && dim() === fromWorld && !state.fireResistance && (state.health ?? 20) <= 12 &&
        state.pos && state.pos.y >= 48 && have(/_pickaxe$/) > 0 &&
        /устье в пещеру|newly visible opening/i.test(stopWhy)) {
      const yBeforeDrop = state.pos.y
      log(`домой на малом хп (${Math.round(state.health ?? 0)}) без FR: штрек упёрся в проём — спускаюсь на 4 бл. под линию огня вместо открытого goto`)
      const stDrop = await stairs(4)
      if (died || dim() !== fromWorld) return false
      if (interrupted(stDrop)) return false
      if (state.pos && state.pos.y <= yBeforeDrop - 2) {
        t = await act('nether_tunnel', tArgs())
        await refresh()
        if (died || dim() !== fromWorld) return false
        if (interrupted(t)) return false
        if (distanceTo(p) <= range + 2) return true
      }
      if ((state.health ?? 20) <= 12 && ((sit.foes ?? 0) > 0 || (state.tactics?.threatLevel ?? 0) >= 1)) {
        log('штрек под проёмом не прошёл при малом хп и угрозе — открытый марш не начинаю')
        return false
      }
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
  let bruteReplanStalls = 0
  let bestGoalDist = fromWorld === 'the_nether' && state.pos ? Math.hypot(p.x - state.pos.x, p.z - state.pos.z) : Infinity
  let netherAnchor = fromWorld === 'the_nether' && state.pos ? { x: state.pos.x, y: state.pos.y, z: state.pos.z } : null
  for (let k = 0; k < Math.round(12 * 64 / LEG) && !died; k++) {
    await refresh()
    if (died || dim() !== fromWorld || tacticalRevision !== fromRevision) return false
    if (!have(/_pickaxe$/)) await ensurePick()
    const dx = p.x - state.pos.x
    const dz = p.z - state.pos.z
    const far = Math.hypot(dx, dz)
    // W174: при внешнем пешем подходе к бастиону (с >48 бл.) останавливаемся на безопасном периметре <=36 бл., чтобы не заходить пешком к брутам!
    if (outerBastionWalk && site && Math.hypot(site.x - state.pos.x, site.z - state.pos.z) <= 36 && Math.hypot(site.x - state.pos.x, site.z - state.pos.z) > range + 2) {
      log(`внешний подход к бастиону вышел на периметр ${Math.round(Math.hypot(site.x - state.pos.x, site.z - state.pos.z))} бл. — передаю закрытому штреку`)
      return false
    }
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
    // W171 (w170-l3 s4@y=87→123): в Аду, если цель ниже тела более чем на 12 бл., передаём целевую y
    // даже на промежуточных отрезках — тогда goto.goalBelow() не запускает escapePit вверх к бедроку!
    const legY = direct && typeof p.y === 'number'
      ? p.y
      : (dim() === 'the_nether' && typeof p.y === 'number' && state.pos && state.pos.y > p.y + 12
        ? Math.max(Math.round(p.y), Math.round(state.pos.y) - 8)
        : undefined)
    // W195 + W202 (w194-l3 s4@123.4м hp=1; w201-l3 s1@53.0м hp=11 ReturnHomeForSupply goto(walkOnly:true) упал y=67→44!):
    // в Аду ВСЕГДА передаём maxFallHp:0 при ЛЮБОМ хп, а при hp<=12 дополнительно запрещаем sprint/sprintJump!
    const netherSafeGoto = dim() === 'the_nether'
      ? {
          descent: false,
          maxFallHp: 0,
          ...((state.health ?? 20) <= 12 ? { sprint: false, sprintJump: false } : {}),
          ...(approachingBastion ? { ironOk: false } : {})
        }
      : {}
    const hpBeforeGoto = state.health ?? 20
    const r = await act('goto', { x: leg.x, ...(legY !== undefined ? { y: legY } : {}), z: leg.z, range: direct ? range : Math.min(range, 8), timeoutSeconds: gotoTimeout, ...(dim() === 'the_nether' ? netherSafeGoto : keepSurface ? { surface: true } : {}) })
    if (report && r.code === 'BRUTE_MEMORY_REPLAN' && state.pos) report.bruteAt = { ...state.pos }
    if (approachingBastion && /BASTION_SEARCH_SUPPLY/.test(String(r.error || r.detail?.stopped || ''))) {
      log('подход к бастиону встал без расходной кирки (BASTION_SEARCH_SUPPLY) — выхожу на докрафт каменной кирки')
      return false
    }
    // W204 (w203-l3 s4@71.3м: стрелы пиглинов в ReturnHomeForSupply без кирки):
    // при получении урона на пешем отрезке Ада (hp <= 12 и просадка >= 2) и наличии >= 6 блоков ставим мгновенную коробку
    // и отдаём ход перепланированию/лечению вместо продолжения открытого марша под арбалетами!
    if (fromWorld === 'the_nether' && !died && !(typeof sit === 'object' && sit?.inLava) && (state.health ?? 20) <= 12 &&
        (state.health ?? 20) <= hpBeforeGoto - 2 && typeof have === 'function' &&
        have(/^(cobblestone|cobbled_deepslate|netherrack|blackstone|basalt|stone|dirt|nether_bricks|soul_soil|polished_blackstone_bricks)$/) >= 6) {
      log(`ход по Аду под обстрелом (хп ${Math.round(hpBeforeGoto)}→${Math.round(state.health ?? 0)}) — закрываюсь коробкой вместо открытого шага`)
      await act('shelter', { mode: 'box' }).catch(() => null)
      await refresh()
      return false
    }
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
        bruteReplanStalls = 0
      } else if (legFailed) {
        if (r.code === 'BRUTE_MEMORY_REPLAN' && movedFromAnchor < 2) {
          bruteReplanStalls++
          // W167 (w166-l25-ne-run s4@40..44м): без кирки на одной запертой клетке 3×48с BRUTE_MEMORY_REPLAN вешали
          // ReturnHomeForSupply — после 2 подряд отказов без сдвига отдаём управление вызывающему сразу для нового наблюдения.
          if (bruteReplanStalls >= 2 && !have(/_pickaxe$/)) {
            log(`ход по Аду без кирки упёрся в BRUTE_MEMORY_REPLAN ${bruteReplanStalls}× на одном месте — выхожу для перепланирования`)
            return false
          }
        } else if (movedFromAnchor >= 2) {
          bruteReplanStalls = 0
        }
        netherGoalStalls++
        if (netherGoalStalls >= 2 && !netherEscapeTried) {
          netherEscapeTried = true
          const trapPos = { x: state.pos.x, y: state.pos.y, z: state.pos.z }
          const baseHeading = Math.atan2(p.z - trapPos.z, p.x - trapPos.x)
          if (!have(/_pickaxe$/)) {
            const canBuildLocalExit = have('obsidian') >= 10 && typeof lighter === 'function' && !!lighter()
            // W184 (w183-l25 s4 389 ходов на (97,86,65), w183-l3 s1 60 мин на (103,47,27)):
            // при 2+ подряд отказах No path/не дошёл на месте (movedFromAnchor===0) deadEndWall РАНЬШЕ был false,
            // из-за чего выход из тупика и descent:true с подставкой блоков вообще НИ РАЗУ не запускались!
            const errTxt = String(r.error || r.detail?.stopped || '')
            const deadEndWall = movedFromAnchor >= 2 ||
              (netherGoalStalls >= 2 && (curGoalDist > 32 || !report?.bruteAt)) ||
              /голыми руками не ломается|dig-flag|застрял на air у netherrack|No path|не дошёл|высоко в Аду без кирки/i.test(errTxt)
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
                  walkOnly: true,
                  maxFallHp: 0,
                  sprint: false,
                  sprintJump: false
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
              // W181 + W184 + W194 (w193-l25 s1@73.2м: goto(y:65, descent:true) с y=84 без кирки шагнул с обрыва на y=57 → DIED!):
              // на высоком обрыве Ада (y>=65 или Δy>6) без кирки НИКОГДА не передаём descent:true и глубокий y — только
              // горизонтальная подставка блоков (descent:false, шаг по Y не глубже 2 бл., maxFallHp:0); в яме (y<65) сохраняем прежний выход.
              const hasScaffold = have(/^(blackstone|cobbled_deepslate|cobblestone|netherrack|basalt|polished_blackstone_bricks)$/) >= 8
              if (hasScaffold && !sit.inLava && !sit.onFire && (state.health ?? 20) >= 12) {
                const highNetherCliff = fromWorld === 'the_nether' && (trapPos.y >= 65 || (typeof p.y === 'number' && trapPos.y - p.y > 6))
                log(highNetherCliff
                  ? `ход по Аду без кирки на обрыве (y=${Math.round(trapPos.y)}): пробую безопасный выход подставкой без спуска с обрыва`
                  : `ход по Аду без кирки: walkOnly не вывел из тупика — пробую выход с подставкой блоков/спуском`)
                const descTargetY = typeof p.y === 'number' && trapPos.y - p.y > 10
                  ? (highNetherCliff ? Math.max(Math.round(p.y), Math.round(trapPos.y) - 2) : Math.round(p.y))
                  : undefined
                for (const angOff of [0, Math.PI, Math.PI / 2, -Math.PI / 2]) {
                  if (died || dim() !== fromWorld) return false
                  const ea = baseHeading + angOff
                  const er = await act('goto', {
                    x: Math.round(trapPos.x + Math.cos(ea) * 24),
                    ...(descTargetY !== undefined ? { y: descTargetY } : {}),
                    z: Math.round(trapPos.z + Math.sin(ea) * 24),
                    range: 4,
                    timeoutSeconds: 30,
                    descent: highNetherCliff ? false : true,
                    maxFallHp: 0
                  })
                  if (interrupted(er)) return false
                  await refresh()
                  if (died || dim() !== fromWorld) return false
                  const escapedDist = state.pos ? Math.hypot(state.pos.x - trapPos.x, state.pos.z - trapPos.z) : 0
                  if (escapedDist >= 10) {
                    log(`вышел из чернитового тупика с подставкой (+${Math.round(escapedDist)} бл.) — пробую обход к цели`)
                    netherGoalStalls = 0
                    netherZeroStalls = 0
                    netherAnchor = { x: state.pos.x, y: state.pos.y, z: state.pos.z }
                    turn = angOff === 0 ? 0 : 1
                    break
                  }
                }
                if (netherGoalStalls === 0) continue
              }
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
            // W205 (w204-l25 s4): на возврате при известном бастионе и единственной iron_pickaxe бережём резерв 24 прочности.
            const stallIronOk = ironOk() && !(nextBastion() &&
              have(/^(iron|diamond|netherite)_pickaxe$/) === 1 && !have(/^(stone|wooden)_pickaxe$/))
            const tr = await act('nether_tunnel', {
              x: p.x,
              y: typeof p.y === 'number' ? p.y : Math.round(state.pos.y),
              z: p.z,
              radius: Math.max(4, range),
              ironOk: stallIronOk,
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

let lastPartialLocalPortal: { x: number; y: number; z: number; at: number; standing: number } | null = null
function hasNearbyPartialPortal (): boolean {
  return !!(lastPartialLocalPortal && state.pos &&
    gameClock.now() - lastPartialLocalPortal.at < 300000 &&
    lastPartialLocalPortal.standing >= 6 &&
    Math.hypot(state.pos.x - lastPartialLocalPortal.x, state.pos.y - lastPartialLocalPortal.y, state.pos.z - lastPartialLocalPortal.z) <= 14 &&
    have('obsidian') >= Math.max(0, 10 - lastPartialLocalPortal.standing))
}
async function buildLocalExitPortal (): Promise<boolean> {
  const resumePartial = hasNearbyPartialPortal()
  if (dim() !== 'the_nether' || died || (!resumePartial && have('obsidian') < 10) || !lighter()) return false
  const shifts: Array<[number, number]> = [[0, 0], [8, 0], [-8, 0], [0, 8], [0, -8]]
  let standing = resumePartial ? (lastPartialLocalPortal?.standing ?? 0) : 0, stay = resumePartial
  for (let attempt = 0; attempt < 5 && dim() === 'the_nether' && !died; attempt++) {
    if (attempt >= 3 && standing < 6) break
    if (attempt > 0 && state.pos && !stay) {
      const [dx, dz] = shifts[attempt % shifts.length]
      log(`обратный портал: площадка не подошла — сдвигаюсь на ${dx},${dz} бл. (${attempt}/4)`)
      await act('goto', { x: Math.round(state.pos.x + dx), z: Math.round(state.pos.z + dz), range: 3, timeoutSeconds: 30, descent: false, maxFallHp: 0 })
      await refresh()
      if (dim() !== 'the_nether' || died) return dim() === 'overworld'
    }
    const b = await act('portal', { radius: attempt === 0 && !resumePartial ? 4 : 8, timeoutSeconds: 150 })
    await refresh()
    if (dim() !== 'the_nether') { lastPartialLocalPortal = null; return dim() === 'overworld' }
    if (!died && b.detail && b.detail.lit) {
      lastPartialLocalPortal = null
      await act('portal', { mode: 'enter', anyPortal: true, timeoutSeconds: 60 })
      await refresh()
      if (dim() !== 'the_nether') return dim() === 'overworld'
    }
    const why = String(b.detail?.stopped || b.error || '')
    const nowStanding = b.detail?.frame?.standing ?? 0
    if (nowStanding >= 6 && state.pos) {
      lastPartialLocalPortal = { x: state.pos.x, y: state.pos.y, z: state.pos.z, at: gameClock.now(), standing: nowStanding }
    }
    // W183 (w182-l25 s1@45м: рама 9/10 встала из-за «в клетке стоит piglin» и была брошена с obsidian=1!):
    // при стоящей раме (>=6/10) или временной помехе моба/сущности — не бросаем раму, ждём 2с и доставляем последний блок!
    const blockedByMob = /в клетке стоит|сущност|моб|мешает|не поставил|не зажг/i.test(why)
    stay = nowStanding > standing || nowStanding >= 6 || blockedByMob
    standing = Math.max(standing, nowStanding)
    if (blockedByMob && !died) {
      log(`обратный портал: рама ${standing}/10 задержана (${why}) — жду 2с и достраиваю`)
      await act('wait', { seconds: 2 }).catch(() => null)
      continue
    }
    if (standing >= 6 && !died && have('obsidian') >= Math.max(0, 10 - standing)) continue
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
let lastRetraceStall: { at: number; x: number; z: number } | null = null
let lastHomeTunnelTac: { at: number; x: number; y: number; z: number; count: number } | null = null
let lastHomeLavaPos: { at: number; x: number; y: number; z: number } | null = null
async function walkHomeFromNether () {
  await unclutter()
  // W166 (w165-l3 s1@56.6м: сгорел в 14 бл. от портала, зайдя в walkHomeFromNether горящим на хп 3):
  // если тело в огне или лаве — сперва сходим с огня/лавы до начала марша домой.
  if (!died && dim() === 'the_nether' && (sit.inLava || sit.onFire || (state as any)?.inLava || (state as any)?.onFire)) {
    const wasInLava = !!(sit.inLava || (state as any)?.inLava)
    await act('escape_fire')
    await sense()
    if (wasInLava && state.pos) lastHomeLavaPos = { at: gameClock.now(), x: state.pos.x, y: state.pos.y, z: state.pos.z }
    if (died || dim() !== 'the_nether') return !died && dim() === 'overworld'
  }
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
    let route
    if (process.env.ND_USE_NAV === '1' && Number.isFinite(home.y)) {
      // Данные о следе остаются в демоне. Решение об уходе пересчитываем
      // после каждого нового наблюдения, старый расчёт при сбое RPC не берём.
      const previous = sit
      const before = tacticalRevision
      const fresh = await sense({ priceHome: { x: home.x, y: home.y, z: home.z } })
      if (died || dim() !== 'the_nether' || !state.pos) return !died && dim() === 'overworld'
      if (before !== tacticalRevision || fresh?.inLava || fresh?.onFire) return false
      if (fresh !== previous) route = fresh?.homeRoute
    }
    const dy = Number.isFinite(home.y) && Number.isFinite(state.pos.y) ? home.y - state.pos.y : 0
    const ch = require('../src/campaign/nether-pause').exitChoice({ homeDistance: Math.hypot(home.x - state.pos.x, dy, home.z - state.pos.z), route, obsidian: have('obsidian'), lighter: !!lighter() })
    log(`выход: ${ch.why}`)
    if (ch.build) {
      if (await buildLocalExitPortal()) return true
      log('новый портал на месте не вывел — к своему')
    }
  }
  // Без кирки закрытый штрек недоступен. Своим путём можно вернуться за инструментом и до первой добычи.
  // W166 (w165-l3 s3@117.1м: 2 пустых retrace 51→51, 40→40, затем retrace при врагах=6 на обрыве → падение y=73→47):
  // пропускаем retrace под толпой врагов (foes>=3 или threat>=2) или если retrace уже дал 0 сдвига рядом за последние 60 с.
  const retraceRecentlyStalled = !!lastRetraceStall && !!state.pos &&
    gameClock.now() - lastRetraceStall.at < 60000 &&
    Math.hypot(state.pos.x - lastRetraceStall.x, state.pos.z - lastRetraceStall.z) < 20
  // W166 + W201 (w200-l3 s1@87.0м: на hp=1 с blaze_rod×1 пошёл в открытый retrace/goto → фаербол):
  // пропускаем retrace при hp<=4, под толпой врагов (foes>=3 или threat>=2) или после недавнего простоя.
  const retraceUnsafe = (state.health ?? 20) <= 4 || (sit.foes ?? 0) >= 3 || (state.tactics?.threatLevel ?? 0) >= 2
  if (process.env.ND_USE_NAV !== '1' && process.env.ND_BLZ_RETRACE === '1' && known.netherPortal && state.pos && !retraceUnsafe && !retraceRecentlyStalled &&
      (!have(/_pickaxe$/) || have(/^(blaze_rod|blaze_powder|ender_pearl|ender_eye)$/) > 0) && Math.hypot(home.x - state.pos.x, home.z - state.pos.z) > 16) {
    // W147/4 (r1/s4: retrace через лаву → escape_fire budget → DIED): не возвращаться по своему следу через лаву.
    // тело в лаве — спасаться и не продолжать retrace по лавовому следу; пешком к порталу безопаснее, чем жечь
    // escape_fire в лаве repeatedly. Два подряд лавовых срыва — прекращаю след и иду пешком (goToward ниже).
    let lavaStops = 0
    let remaining = Infinity
    while (!died && dim() === 'the_nether') {
      if (sit.inLava) {
        await act('escape_fire')
        await sense()
        if (state.pos) lastHomeLavaPos = { at: gameClock.now(), x: state.pos.x, y: state.pos.y, z: state.pos.z }
        if (died || dim() !== 'the_nether') return !died && dim() === 'overworld'
        lavaStops++
        log(`retrace: тело в лаве — спасался (${lavaStops}); не иду по лавовому следу`)
        if (lavaStops >= 2) { log('retrace: лава повторяется — прекращаю возврат по следу, иду пешком к порталу'); break }
        continue
      }
      const trail = await act('fortress', { mode: 'retrace', timeoutSeconds: 150 })
      await refresh()
      if (died || dim() !== 'the_nether') return !died && dim() === 'overworld'
      const d = trail.detail
      log(`возврат по своему следу: ${d?.far0 ?? '?'} → ${d?.far ?? '?'} бл., отрезков ${d?.legs ?? 0}`)
      if (d && !d.ok && !(d.followed > 0) && state.pos) {
        lastRetraceStall = { at: gameClock.now(), x: state.pos.x, z: state.pos.z }
      }
      if (trail.status === 'interrupted' || trail.code === 'TACTICAL') return false
      if (!d || d.ok || d.why || !(d.followed > 0 && d.remaining > 0 && d.remaining < remaining)) break
      remaining = d.remaining
    }
  }
  const approach: TravelReport = { home: true }
  const walkRevision = tacticalRevision
  // W176 + W185 (w175-l25 s3@21.6м; w184-l3 s2@63..65.4м: на hp=9 без еды 3× nether_tunnel:TACTICAL на (52,41,29) → Magma Cube DIED):
  // если путь домой уже рвался тактикой на этой же клетке (90с окно) >=2× — ИЛИ даже 1× при малом хп <=10 —
  // НЕ вскрываем повторно ту же стенку в лицо врагу, а сначала уходим щитовым flee к порталу / вбок!
  const sameTacCell = !!(lastHomeTunnelTac && state.pos && gameClock.now() - lastHomeTunnelTac.at < 90000 &&
    Math.hypot(state.pos.x - lastHomeTunnelTac.x, state.pos.y - lastHomeTunnelTac.y, state.pos.z - lastHomeTunnelTac.z) < 4)
  const woundedHomeTac = (state.health ?? 20) <= 10
  const spExitThreat = !!(home && state.pos && woundedHomeTac &&
    ((sit.foes ?? 0) > 0 || (state.tactics?.threatLevel ?? 0) >= 1) &&
    Math.hypot(home.x - state.pos.x, home.z - state.pos.z) > 16)
  // W190 + W192 (w189-l3 s1@37.4м fire; w191-l3 s3@49.7м Piglin при hp=4 без золотой брони в 8 бл. от портала):
  // в огне без FR (sit.onFire) ИЛИ на критическом hp<=6 НИКОГДА не запускаем открытый flee(portalTrail)!
  // При hp<=6 с едой сначала укрываемся и едим (ne_burrow + eat), а с киркой идём закрытым штреком (tunnelMinDist=4).
  const criticalLowHomeHp = (state.health ?? 20) <= 6
  if (home && state.pos && !died && dim() === 'the_nether' && criticalLowHomeHp && !sit.inLava && !sit.onFire && have(FOOD) > 0) {
    log(`возврат домой: критически мало хп (${Math.round(state.health ?? 0)}) — сначала укрытие и еда перед выходом`)
    await act('ne_burrow', { why: 'критическое хп при возврате домой' }).catch(() => null)
    await act('eat').catch(() => null)
    await refresh()
    if (died || dim() !== 'the_nether') return !died && dim() === 'overworld'
  }
  if (home && state.pos && !died && dim() === 'the_nether' && !sit.inLava && !sit.onFire && (state.health ?? 20) > 6 && ((sameTacCell && lastHomeTunnelTac.count >= 2) || (sameTacCell && (spExitThreat || woundedHomeTac)))) {
    const dxH = home.x - state.pos.x, dzH = home.z - state.pos.z, Lh = Math.hypot(dxH, dzH) || 1
    log(`возврат домой: ${lastHomeTunnelTac.count}× TACTICAL на одной клетке (хп ${Math.round(state.health ?? 0)}) — ухожу под щитом (flee) к порталу`)
    await act('flee', { portalTrail: true, timeoutSeconds: 12, safeDist: 20, toward: [{ x: state.pos.x + (dxH / Lh) * 16, z: state.pos.z + (dzH / Lh) * 16 }], reason: 'отход из-под обстрела/засады по пути домой' }).catch(() => null)
    await refresh()
    if (died || dim() !== 'the_nether') return !died && dim() === 'overworld'
    lastHomeTunnelTac = null
  }
  // W177 (w176-l3 s1@134м: ReturnHomeForSupply nether_tunnel вскрыл лаву у (125,42,24) → 4× escape_fire → повторно полез
  // в ту же лаву → lava climb budget exceeded): после выхода из лавы сдвигаемся вбок на 12 бл. до нового штрека!
  if (home && state.pos && !died && dim() === 'the_nether' && !sit.inLava && !sit.onFire && lastHomeLavaPos &&
      gameClock.now() - lastHomeLavaPos.at < 45000 &&
      Math.hypot(state.pos.x - lastHomeLavaPos.x, state.pos.y - lastHomeLavaPos.y, state.pos.z - lastHomeLavaPos.z) < 6) {
    const dxL = home.x - state.pos.x, dzL = home.z - state.pos.z, Ll = Math.hypot(dxL, dzL) || 1
    const sideX = Math.round(state.pos.x + (-dzL / Ll) * 12)
    const sideZ = Math.round(state.pos.z + (dxL / Ll) * 12)
    log(`возврат домой: только что вышел из лавы у ${Math.round(lastHomeLavaPos.x)},${Math.round(lastHomeLavaPos.z)} — обхожу вбок к ${sideX},${sideZ} до штрека`)
    lastHomeLavaPos = null
    await act('goto', { x: sideX, y: Math.round(state.pos.y), z: sideZ, range: 4, timeoutSeconds: 20, descent: false, maxFallHp: 0 }).catch(() => null)
    await refresh()
    if (died || dim() !== 'the_nether') return !died && dim() === 'overworld'
  }
  const beforeHomeGoPos = state.pos ? { ...state.pos } : null
  // W195 + W201 (w194-l25 s3@67.4м; w200-l3 s1@87.0м: на hp=1 без еды с blaze_rod×1 вышел в открытый ReturnHome goto → фаербол):
  // при hp<=4 сначала ем (если есть еда), а если еды нет/сытость полна и рядом враги/огонь — закрываюсь коробкой shelter(box) вместо открытого goto!
  if (!died && dim() === 'the_nether' && (state.health ?? 20) <= 4 && !sit.inLava) {
    if (have(FOOD) > 0 && (state.food ?? 20) < 20) {
      log(`возврат из Ада на критическом хп (${Math.round(state.health ?? 0)}) — сначала ем перед дорогой`)
      await act('eat', {}).catch(() => null)
      await refresh()
      if (died || dim() !== 'the_nether') return !died && dim() === 'overworld'
    }
    if ((state.health ?? 20) <= 4 && ((sit.foes ?? 0) > 0 || sit.onFire)) {
      log(`возврат из Ада на критическом хп (${Math.round(state.health ?? 0)}) под угрозой — закрываюсь коробкой вместо открытого goto`)
      await act('shelter', { mode: 'box' }).catch(() => null)
      await refresh()
      return false
    }
  }
  // W194 + W196: если без кирки уже несём готовый рецепт в рюкзаке (верстак / 4 доски одной породы + палки / 2 доски одной породы + алмаз/железо/камень) —
  // крафтим кирку МГНОВЕННО до пешего goToward по обрывам!
  if (!died && dim() === 'the_nether' && !have(/^(stone|iron|diamond|netherite)_pickaxe$/) &&
      pickCraftable({ dimension: dim(), health: state.health ?? 20, inventory: state.inventory || {}, pickSwings: 0 }) &&
      typeof tryNetherPickRecovery === 'function') {
    await tryNetherPickRecovery().catch(() => null)
    await refresh()
    if (died || dim() !== 'the_nether') return !died && dim() === 'overworld'
  }
  // У навыка есть журнал входа и проверка видимой рамы. Передаём ему
  // один бюджет пути и перехода. Высоту, след и подход выбирает Nav.
  if (process.env.ND_USE_NAV === '1' && known.netherPortal && Number.isFinite(home?.y)) {
    if (died || tacticalRevision !== walkRevision || sit.inLava || sit.onFire) return false
    const ironOk = !nextBastion() || (process.env.ND_NE_STAY === '1' && pearlsNow() >= eyesWant()) ||
      (!!have(/^(iron|diamond|netherite)_pickaxe$/) && !have(/^(wooden|stone|golden)_pickaxe$/))
    await act('portal', { mode: 'enter', viaTrail: true, ironOk, timeoutSeconds: 270 })
    return !died && dim() === 'overworld'
  }
  // W171 (w170-l25 s1@y=124, s4@y=125, w170-l3 s4@y=123): если тело забралось высоко под потолок Ада (y>=96)
  // и портал сильно ниже (Δy>16) при наличии кирки — сначала безопасно спускаемся вниз до goToward.
  if (home && typeof home.y === 'number' && state.pos && !died && !sit.inLava && !sit.onFire &&
      state.pos.y >= 96 && state.pos.y - home.y > 16 && have(/_pickaxe$/) > 0) {
    log(`высоко в Аду (y=${Math.round(state.pos.y)}, портал на y=${Math.round(home.y)}) — спускаюсь вниз перед дорогой к порталу`)
    for (let step = 0; step < 3 && !died && dim() === 'the_nether' && state.pos && state.pos.y >= 92 && state.pos.y - home.y > 12; step++) {
      const beforeY = state.pos.y
      const down = Math.min(16, Math.max(6, Math.round(state.pos.y - Math.max(home.y, 76))))
      const st = await homePortalStairs(home, down)
      if (dim() !== 'the_nether') return dim() === 'overworld'
      if (died || tacticalRevision !== walkRevision || st.status === 'interrupted' || st.code === 'TACTICAL') return false
      if (state.pos.y >= beforeY - 1) break
    }
    if (dim() !== 'the_nether') return dim() === 'overworld'
  }
  const noteHomeTacCell = () => {
    if (!state.pos) return
    const prevSame = lastHomeTunnelTac && gameClock.now() - lastHomeTunnelTac.at < 90000 &&
      Math.hypot(state.pos.x - lastHomeTunnelTac.x, state.pos.y - lastHomeTunnelTac.y, state.pos.z - lastHomeTunnelTac.z) < 4
    lastHomeTunnelTac = { x: state.pos.x, y: state.pos.y, z: state.pos.z, at: gameClock.now(), count: prevSame ? lastHomeTunnelTac.count + 1 : 1 }
  }
  let reached = true
  if (home) {
    try {
      reached = await goToward(home, 4, 1, null, approach)
    } catch (e: any) {
      // W179 (w178-l25 s1@44..75м: 100+× ReturnHomeForSupply goto:TACTICAL на одной клетке (41,45,-9)):
      // при STRATEGY_INTERRUPTED goToward бросает исключение до строки ниже — фиксируем клетку TACTICAL в catch,
      // чтобы на следующем заходе сработал щитовой flee-выход к порталу вместо 31-минутного цикла на месте!
      if (e && e.strategyInterrupted) noteHomeTacCell()
      throw e
    }
  }
  if (dim() !== 'the_nether') return dim() === 'overworld'
  if (approach.interrupted) {
    noteHomeTacCell()
  } else if (beforeHomeGoPos && state.pos && Math.hypot(state.pos.x - beforeHomeGoPos.x, state.pos.z - beforeHomeGoPos.z) >= 6) {
    lastHomeTunnelTac = null
  }
  if (died || approach.interrupted || tacticalRevision !== walkRevision) return false
  // W34 (#316, w33-l3-fullrun slot-1@114m) + W171: if bot is standing above the Nether portal
  // (horiz <= 24, botY - portalY > 12), descend in controlled lava/void-safe stages before portal enter!
  if (home && typeof home.y === 'number' && state.pos && !died && !sit.inLava && !sit.onFire &&
      Math.hypot(home.x - state.pos.x, home.z - state.pos.z) <= 24 && state.pos.y - home.y > 12 && have(/_pickaxe$/) > 0) {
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
  // W192 (w191-l3 s1@59.7м fell from a high place в portal(enter) с (19,79,10) без кирки; w191-l25 s2@57.9м Magma Cube в 40 бл. без кирки):
  // без кирки сужаем открытый подход portal(enter) до <=32 бл. (сохраняя W106@26 и s1e@30) и запрещаем его с высокого обрыва (y>=65, Δy>=4, dist>12)!
  const hasPickForPortal = have(/_pickaxe$/) > 0
  const homeFlatDist = home && state.pos ? Math.hypot(home.x - state.pos.x, home.z - state.pos.z) : Infinity
  const highCliffNoPick = !hasPickForPortal && !!home && !!state.pos && state.pos.y >= 65 && Number.isFinite(home.y) && (state.pos.y - home.y) >= 4 && homeFlatDist > 12
  const homeNear = !!home && !!state.pos && homeFlatDist <= (hasPickForPortal ? 64 : 32) && !highCliffNoPick
  // The native goto priced the exit from this shelter against remembered brutes. A new
  // portal action would otherwise repeat that same exposed walk with no such receipt.
  const heldByBrute = approach.bruteAt && state.pos && Math.hypot(state.pos.x - approach.bruteAt.x,
    state.pos.y - approach.bruteAt.y, state.pos.z - approach.bruteAt.z) <= 12
  if (!reached && homeNear && !died && !heldByBrute && !sit.inLava && !sit.onFire && (state.tactics?.threatLevel ?? 0) < 2) {
    // W174 (w173-l3 s1@78..96м: 23 мин 8× portal:enter с 6–10 бл. без кирки при oak_planks×8+stick×7+table в сумке!):
    // до и после portal(enter) при 0 кирок сразу докрафчиваем деревянную/каменную кирку, а при отказе порога в <=32 бл.
    // делаем штрек И/ИЛИ короткий goto(range:2) до рамы перед повторным входом!
    if (!have(/_pickaxe$/)) {
      await ensurePick().catch(() => false)
      await refresh()
    }
    log('ход к порталу не довёл — подход самого портала (ступенями к раме)')
    const pr = await act('portal', { mode: 'enter', timeoutSeconds: have(/_pickaxe$/) > 0 ? 180 : 90 })
    if (dim() === 'overworld') return true
    await refresh()
    if (!died && dim() === 'the_nether' && home && state.pos &&
        /до порога портала не дошёл/.test(String(pr?.detail?.stopped || '')) &&
        Math.hypot(home.x - state.pos.x, home.z - state.pos.z) <= 32) {
      if (!have(/_pickaxe$/)) {
        await ensurePick().catch(() => false)
        await refresh()
      }
      if (!died && dim() === 'the_nether' && have(/_pickaxe$/) > 0) {
        log(`подход к порогу портала встал (${Math.round(Math.hypot(home.x - state.pos.x, home.z - state.pos.z))} бл.) — пробиваю штрек к раме`)
        await act('nether_tunnel', { x: home.x, y: typeof home.y === 'number' ? home.y : Math.round(state.pos.y), z: home.z, radius: 2, matchY: true, timeoutSeconds: 60 }).catch(() => null)
        await refresh()
      }
      if (!died && dim() === 'the_nether' && state.pos && Math.hypot(home.x - state.pos.x, home.z - state.pos.z) > 3) {
        log(`подход к порогу портала: короткий goto к раме (${Math.round(Math.hypot(home.x - state.pos.x, home.z - state.pos.z))} бл.)`)
        await act('goto', { x: home.x, ...(typeof home.y === 'number' ? { y: home.y } : {}), z: home.z, range: 2, timeoutSeconds: 30, descent: false, maxFallHp: 0 }).catch(() => null)
        await refresh()
      }
      if (!died && dim() === 'the_nether') await act('portal', { mode: 'enter', timeoutSeconds: 120 }).catch(() => null)
    }
    return dim() === 'overworld'
  }
  // W17-3c + W183: путь к домашнему порталу не прошёл, но есть 10 обсидиана (или недостроенная 6+/10 рама рядом) + огниво — строим/достраиваем портал на месте.
  if (!reached && (have('obsidian') >= 10 || hasNearbyPartialPortal()) && lighter() && !died) {
    log('путь к домашнему порталу закрыт, но есть обсидиан/рама и огонь — строю обратный портал здесь')
    if (await buildLocalExitPortal()) return true
  }
  // W181 (w180-l25 s1@39..75м: 0 кирок, iron_ingot×7 + blackstone×558, 92 бл. от портала — 36 мин пустых goto):
  // если путь к порталу без кирки встал, а в рюкзаке есть материал на головку кирки (алмаз/железо/чернит/камень),
  // добываем 1–2 стебля рукой → верстак + железная/каменная кирка → сразу пробиваем штрек к порталу ниже!
  let pickJustRecovered = false
  if (!reached && home && state.pos && !died && dim() === 'the_nether' && !heldByBrute &&
      !have(/_(pickaxe)$/) && !sit.inLava && !sit.onFire && (state.health ?? 20) >= 12 &&
      (state.tactics?.threatLevel ?? 0) < 2 &&
      (have('diamond') >= 3 || have('iron_ingot') >= 3 || have(/^(blackstone|cobblestone|cobbled_deepslate)$/) >= 3) &&
      typeof tryNetherPickRecovery === 'function') {
    const rec = await tryNetherPickRecovery().catch(() => ({ recovered: false, tried: false }))
    await refresh()
    if (dim() !== 'the_nether') return dim() === 'overworld'
    if (!died && (rec?.recovered || have(/_(pickaxe)$/) > 0)) {
      pickJustRecovered = true
      await sense()
      if (dim() !== 'the_nether') return dim() === 'overworld'
    }
  }
  // P2 (W150 r1/s3: ReturnHomeForSupply ходы 113–125 провал, No path/ROUTE_BLOCKED, «из ямы вылез на 0»): путь
  // домой не прошёл — не сдаваться на полпути. Ручная копка netherrack-штрека к порталу (кирка есть — чернокамень
  // мягкий, nether_tunnel ведёт закрытым штреком к цели), затем повторная попытка входа. Без годной кирки копка
  // бессмысленна — false, и idle.ts (P2) тогда выживает укрытием вместо ожидания под угрозой (смерть Piglin).
  // W205 (w204-l25 s4@27..48м): если уходим домой за припасами с единственной iron_pickaxe (0 каменных/деревянных кирок),
  // сначала пробуем скрафтить расходную каменную кирку (если есть камень + дерево), а в nether_tunnel передаём
  // ironOk:false (protectBastionTravelPick бережёт неприкосновенный резерв 24 прочности под золото бастиона, чтобы
  // не сжечь последнюю iron_pickaxe на незераке и не уходить на 21-минутный MineBastionIron в OW!).
  if (!reached && home && state.pos && !died && dim() === 'the_nether' && !heldByBrute &&
      !have(/^(stone|wooden)_pickaxe$/) && have(/^(iron|diamond|netherite)_pickaxe$/) === 1 &&
      have(/^(blackstone|cobblestone|cobbled_deepslate)$/) >= 3 &&
      (have('stick') >= 2 || have(/_planks$/) >= 2 || have(/_(log|stem|wood|hyphae)$/) >= 1) &&
      typeof tryNetherPickRecovery === 'function' && !sit.inLava && !sit.onFire) {
    await tryNetherPickRecovery().catch(() => null)
    await refresh()
    if (dim() !== 'the_nether') return dim() === 'overworld'
  }
  let homeSupplyBlocked = !!approach.supplyBlocked
  if (!reached && home && state.pos && !died && dim() === 'the_nether' && !heldByBrute &&
      have(/_(pickaxe)$/) > 0 && (pickJustRecovered || sit.pickLeft == null || sit.pickLeft >= 15) && !sit.inLava && !sit.onFire) {
    const hy = Number.isFinite(home.y) ? home.y : state.pos.y
    const dist = Math.hypot(home.x - state.pos.x, hy - state.pos.y, home.z - state.pos.z)
    const exitNeed = typeof eyesWant === 'function'
      ? Math.max(1, Math.min(eyesWant() || 12, typeof EYES_NEED === 'number' ? EYES_NEED : 12))
      : 12
    const hasCarriedExitEyes = typeof carriedExitEyes === 'function' && carriedExitEyes() >= exitNeed
    const homeTunnelIronOk = !nextBastion() ||
      have(/^(stone|wooden)_pickaxe$/) > 0 ||
      have(/^(iron|diamond|netherite)_pickaxe$/) >= 2 ||
      hasCarriedExitEyes
    // W194 (w193-l3 s2@135м: портал в 169 бл. > 160 → после крафта кирок штрек домой вообще не запускался!):
    // расширяем порог до 260 бл. (отрезки внутри nether_tunnel с бюджетом 150с ведут поэтапно к порталу).
    if (dist > 6 && dist <= 260) {
      log(`путь к порталу не прошёл (${Math.round(dist)} бл.) — копаю netherrack-штрек к порталу (${Math.round(home.x)},${Math.round(hy)},${Math.round(home.z)})`)
      const t = await act('nether_tunnel', { x: Math.round(home.x), y: Math.round(hy), z: Math.round(home.z), radius: 4, ironOk: homeTunnelIronOk, timeoutSeconds: 150 })
      await refresh()
      if (dim() !== 'the_nether') return dim() === 'overworld'
      if (/BASTION_SEARCH_SUPPLY/.test(String(t?.detail?.why || t?.detail?.note || t?.error || ''))) homeSupplyBlocked = true
      if (!died && t && t.status !== 'interrupted' &&
          (t.detail?.ok === true || (state.pos && Math.hypot(home.x - state.pos.x, home.z - state.pos.z) <= 16))) {
        log('netherrack-штрек к порталу дошёл — вхожу')
        await act('portal', { mode: 'enter', timeoutSeconds: 90 })
        return dim() === 'overworld'
      }
    }
  }
  // W191 (w190-l3 s1@69..128м): если штрек домой встал именно по BASTION_SEARCH_SUPPLY (нет расходной кирки)
  // вдали от бастиона (не у стен бастиона и не под брутом/огнём) — делаем контролируемый пеший отрезок к порталу,
  // а не стоим на одной клетке с отказом «переход пешком не запускаю»!
  const nearBastionHome = !!state.pos && (known.bastions || []).some((b: any) => b && b.x != null && Math.hypot(b.x - state.pos.x, b.z - state.pos.z) <= 48)
  if (!reached && homeSupplyBlocked && home && state.pos && !died && dim() === 'the_nether' && !heldByBrute && !nearBastionHome &&
      !sit.inLava && !sit.onFire && (state.health ?? 20) >= 12 && (state.tactics?.threatLevel ?? 0) < 2) {
    const hy = Number.isFinite(home.y) ? home.y : state.pos.y
    const dist = Math.hypot(home.x - state.pos.x, home.z - state.pos.z)
    // W194 (w193-l3 s2@135м: портал в 169 бл. > 160 → после крафта кирок штрек домой вообще не запускался!):
    // расширяем порог до 260 бл. (отрезки внутри nether_tunnel с бюджетом 150с ведут поэтапно к порталу).
    if (dist > 6 && dist <= 260) {
      log(`штрек домой без расходной кирки вдали от бастиона (${Math.round(dist)} бл.) — контролируемый пеший выход к порталу`)
      const legK = Math.min(1, 32 / dist)
      const wx = Math.round(state.pos.x + (home.x - state.pos.x) * legK)
      const wz = Math.round(state.pos.z + (home.z - state.pos.z) * legK)
      await act('goto', { x: wx, y: Math.round(hy), z: wz, range: 6, descent: false, walkOnly: true, maxFallHp: 0, sprint: false, sprintJump: false, timeoutSeconds: 45 }).catch(() => null)
      await refresh()
      if (dim() !== 'the_nether') return dim() === 'overworld'
      if (!died && state.pos && Math.hypot(home.x - state.pos.x, home.z - state.pos.z) <= 16) {
        await act('portal', { mode: 'enter', timeoutSeconds: 90 })
        return dim() === 'overworld'
      }
    }
  }
  if (!reached) { log('безопасный путь к порталу не пройден — переход пешком не запускаю'); return false }
  await act('portal', { mode: 'enter', timeoutSeconds: 120 })
  return dim() === 'overworld'
}

export { homeLeash, walkAway, awayFrom, netherVia, goToward, buildLocalExitPortal, carriedExitEyes, leaveBlazeFire, returnFromNether }

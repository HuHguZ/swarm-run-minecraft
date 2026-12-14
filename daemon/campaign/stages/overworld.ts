'use strict'
// Этапы верхнего мира: wood, stone, food, iron, water, cast, diamond, obsidian, portal.
import { OW_DEEP, OW_HEAR } from '../flags'
import { stage, strategyInterrupted, state, sit, died, known, fightGearWanted, foodHuntEmpty, foodSpentMs,
  waterSearchView, knownWater, lavaSourceKnown, castSurfaceFailed, deepLava, descendLava, skyLavaSeen, naturalTried, shaftWaterSeen, setCastSurfaceFailed,
  setDeepLava, setFoodHuntEmpty, setFoodSpentMs, setHunting, setLavaSourceKnown, setShaftWaterSeen, setSkyLavaSeen, setSkyLookAt,
  setWaterDeepFailAt, setWaterSearchFailedView } from '../state'
import { log } from '../log'
import { have, y, dim, LOGS, COBBLE, FOOD, foodUnits, PICK_STONE, PICK_IRON, PICK_DIAMOND, planksFor, woodNow, fillerCount,
  portalBuckets, rodsNow, goldOn, shieldOn, lighter } from '../queries'
import { sense, readMemory, lavaBadSites, refresh } from '../observe'
import { canWorkAtNight, nightHold, weakAndHungry, fightReady, defStage, FOOD_STOCK, foodShort, near3,
  surfaceLavaNear, owFastTrack } from './table'
import { act } from '../act'
import { awayFromWater, leaveWater, mobInTheWay, inlandWaterOrigin } from '../danger'
import { nightGuard, recoverGuard } from '../guards'
import { walkAway, awayFrom, goToward } from '../travel'
import { craft, sticks, spares, lumber, unclutter, ensurePick, bucketOnTheWay, mineSeenAll, ironToSmelt, smeltAll, lightUp,
  torches, ensurePreNetherKit } from '../kit'
import { descend, toSurface } from '../underground'
import { spendIron, ARMOR_COST, ARMOR_SLOT, gearWorth, worn } from '../gear'
import { foodRun, quickHunt, cook } from '../food'
import { castForKit, kitWaterHere, nightWaterLeg, waterSearchDirection, ensureFlint, earlyFlint } from '../portal-kit'
import { NATURAL, dayLavaStep, skyLavaLook, castSiteFails, castSiteFailAt, lavaAtSeenRuins, lootSeenStructures,
  surfaceLavaSurvey, naturalCast, lavaLookout, getEmptySurfaceLavaSurveys, recordEmptySurfaceLavaSurvey } from '../scout'
import { deepBad, listenForLava, deepCast, leaveWardenAtLava, surfaceShaftNear, waterViaShaft, deepWater, approachCastLava } from '../deep-cast'
import { wearGold } from '../nether-trip'
import * as gameClock from '../../src/game-clock'
let ironRuns = 0
let ironLeg = 0 // сквозной номер штрека этапа iron (змейка между заходами)
const ironBlocked = new Set() // «x,y,z:сторона» — штрек отсюда туда не пошёл (глубокий путь)

let woodRoofed = 0
// W2-3b (слот 2, безлесный береговой спавн): сквозной счётчик пустых поисков брёвен и систематический
// перебор сторон света для броска вглубь суши (120–160 бл.) с приоритетом y >= 64 и прочь от воды/пляжа.
let woodEmptySearches = 0
let woodInlandHeadingIdx = 0
const woodBlockedTargets = new Map<string, number>()
const WOOD_CARDINALS = [
  { dir: 'south', yaw: 0, dx: 0, dz: 1 },
  { dir: 'west', yaw: 90, dx: -1, dz: 0 },
  { dir: 'north', yaw: 180, dx: 0, dz: -1 },
  { dir: 'east', yaw: 270, dx: 1, dz: 0 }
] as const
function resetWoodSearchState () {
  woodEmptySearches = 0
  woodInlandHeadingIdx = 0
  woodRoofed = 0
  woodBlockedTargets.clear()
}
function scoreInlandWoodDirection (
  cand: { dir: string; dx: number; dz: number },
  probe: { name?: string; pos?: { y: number }; water?: boolean; biome?: string } | null,
  waterFrom: { x: number; z: number } | null,
  pos: { x: number; z: number } | null,
  rotRank: number
): number {
  // Систематический сдвиг по сторонам света (rotRank = 0 — следующая неиспробованная сторона).
  let s = -rotRank * 6
  if (probe) {
    const nm = String(probe.name || '')
    const bio = String(probe.biome || '')
    if (/_log$|_leaves$/.test(nm)) s += 200
    if (probe.water || /water|ice|kelp|seagrass/.test(nm)) s -= 120
    if (/ocean|beach|river/i.test(bio)) s -= 40
    else if (bio) s += 15
    if (probe.pos && Number.isFinite(probe.pos.y)) {
      if (probe.pos.y >= 64) s += 20 + Math.min(20, probe.pos.y - 64)
      else s -= 30
    }
    if (/sand|red_sand/.test(nm)) s -= 15
    else if (/grass_block|dirt|podzol|stone|moss|coarse_dirt/.test(nm)) s += 15
  }
  if (waterFrom && pos) {
    const awayX = pos.x - waterFrom.x
    const awayZ = pos.z - waterFrom.z
    const len = Math.hypot(awayX, awayZ)
    if (len > 0.5) {
      const dot = (cand.dx * awayX + cand.dz * awayZ) / len
      s += dot * 35
    }
  }
  return s
}
async function harvestHighWood(at, count) {
  if (!at || !state.pos || !Number.isFinite(at.y) || have(/_pickaxe$/) || !sit.surface) return false
  const rise = Math.ceil(at.y - state.pos.y - 4)
  const across = Math.hypot(at.x - state.pos.x, at.z - state.pos.z)
  // A distant tree high above the player can require a staircase up a cliff.
  // A shallow approach usually costs less on foot than gathering and placing supports.
  if (rise < 4 || rise * 2 < across) return false
  const remaining = () => Math.max(0, rise - fillerCount() - have('coarse_dirt'))
  if (remaining()) {
    await act('mine', { block: 'dirt,coarse_dirt', count: remaining(), radius: 8, dry: true, timeoutSeconds: 2 * remaining() + 10 })
    if (died || strategyInterrupted) return false
  }
  if (remaining()) {
    // Sandstone is craftable in the player's 2x2 grid and stays in a horizontal step.
    const sandOnHand = () => have('sand') + have('red_sand')
    const wanted = remaining() * 4
    const deadline = gameClock.now() + Math.min(300, 2 * Math.max(0, wanted - sandOnHand()) + 10) * 1000
    while (sandOnHand() < wanted && gameClock.now() < deadline) {
      const before = sandOnHand()
      await act('mine', { block: 'sand,red_sand', count: wanted - before, radius: 14, dry: true,
        timeoutSeconds: Math.max(1, Math.ceil((deadline - gameClock.now()) / 1000)) })
      if (died || strategyInterrupted) return false
      if (sandOnHand() <= before) break
    }
    for (const [sand, stone] of [['sand', 'sandstone'], ['red_sand', 'red_sandstone']]) {
      const blocks = Math.min(remaining(), Math.floor(have(sand) / 4))
      if (blocks) await act('craft', { item: stone, count: blocks })
      if (died || strategyInterrupted) return false
    }
  }
  if (remaining() >= rise) return false
  // Keep the observed tree height and allow construction for this approach. The strict
  // walking profile disallows towers even with enough sandstone in the inventory.
  await act('goto', { x: at.x, y: at.y, z: at.z, range: 4, surface: true, timeoutSeconds: 90 })
  if (died || strategyInterrupted) return false
  const treeRange = Math.hypot(at.x - state.pos.x, at.y - state.pos.y, at.z - state.pos.z)
  const cut = await act('mine', { block: 'any_log', count, radius: Math.ceil(treeRange) + 8,
    dry: true, timeoutSeconds: 120 })
  return !!cut.detail?.dug
}
async function sprintInlandForWood () {
  if (sit.inWater) {
    if (typeof leaveWater === 'function') await leaveWater()
    if (typeof awayFromWater === 'function') await awayFromWater(24)
    await sense()
    if (died || strategyInterrupted) return
  }
  const obs = await act('observe', { radius: 24, fair: true })
  if (died || strategyInterrupted || obs.status === 'interrupted') return
  const waterFrom = typeof inlandWaterOrigin === 'function' ? inlandWaterOrigin(obs, state.pos) : null
  const ordered = WOOD_CARDINALS.map((c, idx) => ({ c, rotRank: (idx - woodInlandHeadingIdx + 4) % 4 }))
  let best = ordered[0].c
  let bestScore = -Infinity
  for (const { c, rotRank } of ordered) {
    const r = await act('perceive', { mode: 'surface', yaw: c.yaw, pitch: 20, maxDist: 96 })
    if (died || strategyInterrupted || r.status === 'interrupted') return
    const sc = scoreInlandWoodDirection(c, r.detail?.surface || null, waterFrom, state.pos, rotRank)
    if (sc > bestScore) { bestScore = sc; best = c }
  }
  woodInlandHeadingIdx = (WOOD_CARDINALS.findIndex(c => c.dir === best.dir) + 1) % 4
  const from = state.pos && { ...state.pos }
  const sprintDist = 140
  log(`дерево: ${woodEmptySearches} пустых поисков в R48 — рывок вглубь суши ${sprintDist} бл. на ${best.dir} (оценка ${Math.round(bestScore)})`)
  const e = await act('explore', {
    block: 'any_log', radius: 128, stepDistance: sprintDist, direction: best.dir,
    surface: true, dry: true, timeoutSeconds: 60
  })
  if (died || strategyInterrupted || e.status === 'interrupted') return
  const at = e.detail && e.detail.found && e.detail.at
  const atKey = at && Number.isFinite(at.x) && Number.isFinite(at.z) ? `${Math.round(at.x / 16)},${Math.round(at.z / 16)}` : ''
  const atBlocked = !!(atKey && typeof woodBlockedTargets !== 'undefined' && (woodBlockedTargets.get(atKey) || 0) >= 1)
  if (at && !atBlocked && state.pos && Math.hypot(at.x - state.pos.x, (at.y ?? state.pos.y) - state.pos.y, at.z - state.pos.z) > 4) {
    let g: any
    try {
      g = await act('goto', { x: at.x, y: at.y, z: at.z, range: 4, timeoutSeconds: 60, surface: 'strict' })
    } catch (err: any) {
      if (atKey && typeof woodBlockedTargets !== 'undefined' && err && err.strategyInterrupted) {
        woodBlockedTargets.set(atKey, (woodBlockedTargets.get(atKey) || 0) + 1)
      }
      throw err
    }
    if (atKey && typeof woodBlockedTargets !== 'undefined' && (g.status !== 'done' || g.code === 'TACTICAL' || g.detail?.stopped)) {
      woodBlockedTargets.set(atKey, (woodBlockedTargets.get(atKey) || 0) + 1)
    }
    return
  }
  if (at && !atBlocked) return
  // Если explore прошёл меньше 80 бл. — два быстрых отрезка по 75 бл. (= 150 бл.) вглубь суши.
  const moved = from && state.pos ? Math.hypot(state.pos.x - from.x, state.pos.z - from.z) : 0
  const boxedIn = moved < 1 && /пути нет ни в одну из 8 сторон/.test(String(e.detail?.note || e.error || ''))
  if (moved < 80 && state.pos) {
    for (let leg = 0; leg < 2 && !died && !strategyInterrupted; leg++) {
      const tx = Math.round(state.pos.x + best.dx * 75)
      const tz = Math.round(state.pos.z + best.dz * 75)
      const g = await act('goto', { x: tx, z: tz, range: 8, timeoutSeconds: 45, surface: 'strict' })
      if (died || strategyInterrupted || g.status === 'interrupted') return
      if (boxedIn && g.status !== 'done') return
      if (leg === 0) {
        const peek = await act('mine', { block: 'any_log', count: 1, radius: 48, timeoutSeconds: 30 })
        if (peek.detail && peek.detail.dug) { woodEmptySearches = 0; return }
      }
    }
  }
}
defStage('wood', () => !have(/_pickaxe$/) ||
  (!!known.portal && !owFastTrack() && rodsNow() < 7 && woodNow() < 4 && ((!shieldOn() && have('iron_ingot') > 0) || have(/_pickaxe$/) <= 2)), async (bootstrap = null) => {
  const recovering = !!known.portal
  // S: the first pick unlocks stone work. Stock for fuel/shield/spares keeps its existing replenishment price;
  // it is not a prerequisite for crafting a physically affordable pick now.
  const firstPick = process.env.ND_OW_STARTER === '1' && dim() === 'overworld' &&
    state.playPolicy?.mode === 'speedrun' && !recovering && !have(/_pickaxe$/)
  const starterPlanks = () => (have('crafting_table') ? 0 : 4) + 3 +
    2 * Math.ceil(Math.max(0, 2 - have('stick')) / 4)
  const starter = process.env.ND_ROUTE === '1' && !recovering && process.env.ND_ROUTE_WOOD_ONCE !== '0' &&
    have(/_pickaxe$/) && have('crafting_table') && have('stick') >= 2
  const stock = () => starter ? have(LOGS) : woodNow()
  // Спидран: 6 брёвен на старте хватает на верстак, кирки и палки, остальное — reserve() по ходу; 14 гоняли по редколесью
  // 15 мин до первой ночи (cl-u 14.10: 4 бревна, ещё 10 искал — смерть от утопленника на 15-й мин).
  const want = bootstrap ?? (starter ? 5 : recovering ? 4 : (process.env.ND_ROUTE === '1' && !known.portal ? (Number(process.env.ND_ROUTE_WOODN) > 0 ? Number(process.env.ND_ROUTE_WOODN) : 6) : state.playPolicy?.mode === 'speedrun' ? 6 : 14))
  const missingLogs = () => firstPick
    ? have(/_pickaxe$/) ? 0 : Math.ceil(Math.max(0, starterPlanks() - have(/_planks$/) - 4 * have(LOGS)) / 4)
    : want - stock()
  await sense()
  // Library floors and mineshaft supports can supply the missing handle without leaving these corridors.
  if (known.stronghold?.entered && !sit.surface && dim() === 'overworld' && !have(/_pickaxe$/) &&
      have(COBBLE) >= 3 && have('crafting_table')) {
    const missingPlanks = have('stick') >= 2 || have(LOGS) ? 0 : Math.max(0, 2 - have(/_planks$/))
    if (missingPlanks > 0) {
      const m = await act('mine', { block: 'any_planks', count: missingPlanks, radius: 16, fair: true, dry: true, timeoutSeconds: 20 })
      if (m.status === 'interrupted' || died || strategyInterrupted) return
      await refresh()
    }
    if ((have('stick') >= 2 || have(LOGS) || have(/_planks$/) >= 2) && await ensurePick()) {
      log('крепость: собрал рабочую кирку на месте')
      return
    }
  }
  // W182 (w181-l3 s4@107m: at y=-32, hp=3, 0 pickaxes after "рядом враг", wood stage called shelter(exit)
  // stepping out of its sealed 1x1 column straight into a cave Skeleton -> DIED): skip shelter(exit) deep
  // underground without a pickaxe when critically low HP (<=4) or under threat!
  const unsafeDeepWoodExit = !have(/_pickaxe$/) && typeof y === 'function' && y() < 40 &&
    ((state.health ?? 20) <= 4 || (sit.foes ?? 0) > 0 || (state.tactics?.threatLevel ?? 0) >= 1)
  if (!firstPick && !sit.surface && !sit.night && !unsafeDeepWoodExit) {
    const ex = await act('shelter', { mode: 'exit' })
    const exWhy = String((ex && ex.detail && ex.detail.stopped) || (ex && ex.error) || '')
    // W31 (w30-l3-fullrun slot-2@148.3m): trapped in a dirt hole sealed with a stone/deepslate cap and 0 pickaxes.
    // Dig 2 blocks sideways through a soft wall to step out from under the unmineable cap, then exit straight up.
    // W32 (w31-l3-fullrun slot-4@147.3m): skip sideways breakout deep underground (y < 40) on natural stone/deepslate
    // pillar climbs so wood goes straight to toSurface() instead of calling unstuck next to cave mobs.
    const shallowCap = typeof y !== 'function' || y() >= 40 || !/^(deepslate|stone) голыми руками/i.test(exWhy)
    if (!died && !sit.surface && !have(/_pickaxe$/) && shallowCap && /голыми руками не ломается|кирки.*нет/i.test(exWhy)) {
      log(`дерево: потолок не сломать без кирки (${exWhy.slice(0, 70)}) — пробиваюсь 2 бл. вбок из-под пробки`)
      let sidestepped = false
      for (const dir of ['north', 'east', 'south', 'west']) {
        if (died) break
        const t = await act('tunnel', { direction: dir, length: 2, torchEvery: 0, hand: true, timeoutSeconds: 80 })
        if (died) break
        if (t && t.detail && ((t.detail.walked ?? 0) >= 1 || (t.detail.dug ?? 0) >= 2)) { sidestepped = true; break }
      }
      if (!died) {
        if (sidestepped) await act('shelter', { mode: 'exit' })
        else await act('unstuck', {})
        await sense()
      }
    }
  }
  for (let i = 0; i < 10 && missingLogs() > 0; i++) {
    await nightGuard()
    await recoverGuard()
    await sense()
    // Наверх не вышло (кирки нет, свод скалы/навес над головой — s8b-a1-7, W2-1 слот 4): брёвна по видимости и в сторону по поверхности.
    if (!firstPick && !sit.surface && (!sit.night || canWorkAtNight()) && dim() === 'overworld' && typeof toSurface === 'function' && !(await toSurface())) {
      if (process.env.ND_WOOD_ROOFED !== '0' && !have(/_pickaxe$/) && ++woodRoofed <= 3 && !died) {
        log(`дерево: наверх не выйти — брёвна на виду, потом в сторону (${woodRoofed}/3)`)
        const m0 = await act('mine', { block: 'any_log', count: Math.max(1, missingLogs()), radius: 32, timeoutSeconds: 90 })
        if (m0.detail && m0.detail.dug) woodEmptySearches = 0
        else if (stock() < want) await walkAway(28, Math.PI / 2)
        continue
      }
      break
    }
    const m = await act('mine', { block: 'any_log', count: missingLogs(), radius: 48, timeoutSeconds: firstPick ? 60 : 240 })
    if (m.detail && m.detail.dug) woodEmptySearches = 0
    if (missingLogs() <= 0) break
    if (m.status !== 'done' || !(m.detail && m.detail.dug)) {
      // W9-3b (Slot 1 +36m): under ND_OW_STARTER=1 (firstPick=true), try visible logs under a canopy first;
      // if none are visible AND we are still underground (!sit.surface), climb to surface instead of looping explore underground!
      if (firstPick && !sit.surface && (!sit.night || canWorkAtNight()) && dim() === 'overworld' && typeof toSurface === 'function') {
        if (!(await toSurface())) break
        continue
      }
      if (!/не вижу/.test(String(m.error || ''))) { await walkAway(20, Math.PI / 2); continue }
      woodEmptySearches++
      if (woodEmptySearches >= 2) {
        await sprintInlandForWood()
        if (died || strategyInterrupted) break
        continue
      }
      // Дерево видно дальше 48 (прорисовка фермы 128): пустыня и степь — деревья у горизонта (cl-c/cl-d 14.10: 8–18 мин без
      // единого бревна). Видимое — дойти до него, потом рубить.
      const e = await act('explore', { block: 'any_log', radius: firstPick ? 128 : 96, stepDistance: 80,
        timeoutSeconds: firstPick ? 60 : 120, ...(firstPick ? { surface: true, dry: true } : {}) })
      const at = e.detail && e.detail.found && e.detail.at
      if (died || strategyInterrupted) break
      const targetKey = at && Number.isFinite(at.x) && Number.isFinite(at.z) ? `${Math.round(at.x / 16)},${Math.round(at.z / 16)}` : ''
      if (at && targetKey && typeof woodBlockedTargets !== 'undefined' && (woodBlockedTargets.get(targetKey) || 0) >= 1) {
        woodEmptySearches++
        log(`дерево: путь к ${Math.round(at.x)},${Math.round(at.z)} уже срывался угрозой — ухожу вглубь суши`)
        if (typeof sprintInlandForWood === 'function') await sprintInlandForWood()
        else await walkAway(60, Math.PI / 2)
        if (died || strategyInterrupted) break
        continue
      }
      if (at && typeof harvestHighWood === 'function' && await harvestHighWood(at, missingLogs())) continue
      if (died || strategyInterrupted) break
      if (at && state.pos && Math.hypot(at.x - state.pos.x, (at.y ?? state.pos.y) - state.pos.y, at.z - state.pos.z) > 4) {
        let g: any
        try {
          // A log seen on a mesa or canopy can be directly above a separate cave floor.
          g = await act('goto', { x: at.x, y: at.y, z: at.z, range: 4, timeoutSeconds: 90, surface: 'strict' })
        } catch (err: any) {
          if (targetKey && typeof woodBlockedTargets !== 'undefined' && err && err.strategyInterrupted) {
            woodBlockedTargets.set(targetKey, (woodBlockedTargets.get(targetKey) || 0) + 1)
            woodEmptySearches++
          }
          throw err
        }
        if (targetKey && typeof woodBlockedTargets !== 'undefined' && (g.status !== 'done' || g.code === 'TACTICAL' || g.detail?.stopped)) {
          woodBlockedTargets.set(targetKey, (woodBlockedTargets.get(targetKey) || 0) + 1)
          if (g.status === 'interrupted' || g.code === 'TACTICAL') {
            woodEmptySearches++
            break
          }
        }
      }
      else if (!at) await walkAway(60, Math.PI / 3)
    }
  }
  if ((recovering || firstPick) && have(/_pickaxe$/)) return
  if (!firstPick && starter && stock() >= want) {
    if (!known.lava) await act('observe', { radius: 48 })
    return
  }
  // W160 (#694, w159-l3-fullrun s3@63..126m: returned from Nether with crimson_planks×100, acacia_planks×4,
  // stick×7, crafting_table×1, 0 logs, 0 pickaxes -> planksFor() was null and !firstPick threw «брёвен нет»,
  // causing a 63-minute OW deadlock!): accept carried *_planks whenever wood stage needs to craft a pickaxe!
  const logPlanks = planksFor()
  const planks = logPlanks || Object.keys(state.inventory || {}).find(k => /_planks$/.test(k) && have(k) > 0) || null
  if (!planks) throw new Error('брёвен нет')
  const boards = firstPick ? starterPlanks() : 12
  if (logPlanks && have(/_planks$/) < boards) await craft(logPlanks, boards - have(/_planks$/))
  if (!have('crafting_table')) await craft('crafting_table')
  await sticks(firstPick ? 2 : 6)
  // W66 (w65-l3-fullrun slot-4@53m): when resupplying wood after portal exists with cobble already in hand,
  // craft stone_pickaxe(s) directly instead of wasting sticks on a wooden_pickaxe before night falls!
  if (known.portal && !have(PICK_STONE) && have(COBBLE) >= 3 && have('stick') >= 2) {
    await craft('stone_pickaxe')
    if (have(COBBLE) >= 3 && have('stick') >= 2) await craft('stone_pickaxe')
  } else {
    await craft('wooden_pickaxe')
  }
  if (!known.lava && !known.portal) await act('observe', { radius: 48 })
})

defStage('stone', () => !have(PICK_STONE) || !have(/_sword$/), async () => {
  // Маршрут (ND_ROUTE_STONETUN=0 — выкл.): в этапе камня — только кирка и меч (5 булыжника); печь — по нужде у жилы под землёй
  // (routeStep ore) или routeFurnaceSupply: «mine stone 13» у поверхности — 83–100 с ходьбы (s8-r1-1, s8-r2-1), а железо из
  // сундуков и голема печи не требует.
  const light = (process.env.ND_ROUTE === '1' || process.env.ND_OW_FAST === '1') && process.env.ND_ROUTE_STONETUN !== '0' && !known.portal
  // W28 (w27-l25-ne-run slot-1@60m TIMEOUT:stone): returning to OW after portal exists only needs enough cobble
  // for 2-3 stone pickaxes (9, or 11 if sword also missing), NOT 24 cobble!
  const netherResupply = !!known.portal
  // Сколько булыжника ещё нужно сейчас: в лёгком режиме — 3 на кирку, пока её нет, и 2 на меч, пока его нет.
  let want = light ? 5 : netherResupply ? (have(/_sword$/) ? 9 : 11) : OW_DEEP ? 13 : 24
  const wantNow = () => light ? (have(PICK_STONE) ? 0 : 3) + (have(/_sword$/) ? 0 : 2) : want
  const safeStone = process.env.ND_ROUTE === '1'
  const pickFirst = safeStone && process.env.ND_ROUTE_PICK_FIRST !== '0'
  let hurt = false
  let triedLocalWood = false
  for (let i = 0; i < 8 && have(COBBLE) < (want = wantNow()); i++) {
    await nightGuard()
    await recoverGuard()
    if (died) return
    await sense()
    // W19 (w18-l2-ow slot-1): никогда не копать камень/лестницу прямо из воды — сперва выйти на сушу.
    if (sit.inWater) {
      await leaveWater()
      await sense()
      if (died || sit.inWater) break
    }
    if (!have(PICK_STONE) && have(COBBLE) >= 3 && process.env.ND_ROUTE === '1') { await sticks(2); await craft('stone_pickaxe') }
    if (light) { want = wantNow(); if (have(COBBLE) >= want) break }
    const firstPick = pickFirst && !have(PICK_STONE)
    const batch = firstPick ? Math.min(want - have(COBBLE), Math.max(1, 3 - have(COBBLE))) : want - have(COBBLE)
    // Булыжник после каменной кирки — штреком вперёд под землёй, а не «mine stone» по видимым блокам: штрек 8 даёт 16 за
    // 24–38 с, mine 13 — 83–100 с ходьбы от блока к блоку (s8-base/s8-r1 06–07.10). ND_ROUTE_STONETUN=0 — выкл.
    if (!firstPick && !hurt && have(PICK_STONE) && process.env.ND_ROUTE_STONETUN !== '0') {
      await sense()
      if (!sit.surface) {
        await act('tunnel', { length: Math.min(10, Math.ceil(batch / 2) + 1), torchEvery: 0, timeoutSeconds: 60 })
        if (have(COBBLE) >= want) break
      }
    }
    const stoneBefore = have('stone')
    const cobbleBefore = have(COBBLE)
    const m = hurt ? { detail: {} } : await act('mine', { block: 'stone', count: batch, radius: safeStone ? 14 : 32, dry: true, timeoutSeconds: 180 })
    if (have(COBBLE) >= want) break
    // W19 (w18-l2-ow slot-1) + W31 (w30-l3-fullrun slot-1): золотая кирка с Шёлковым касанием (руины/деревня) добывает
    // stone вместо cobblestone. Выбрасываем её всегда; если обычной кирки нет — сразу крафтим деревянную из дерева в сумке.
    const dropSilkGoldPick = async (where: string) => {
      if (have('golden_pickaxe') <= 0) return false
      const hasNormalPick = have(/^(wooden|stone|iron|diamond|netherite)_pickaxe$/) > 0
      log(`камень: золотая кирка с Шёлковым касанием${where} даёт stone вместо булыжника — выбрасываю её${hasNormalPick ? ', копаю обычной киркой' : ' и делаю деревянную кирку'}`)
      await act('drop', { item: 'golden_pickaxe', count: 1 })
      if (typeof refresh === 'function') await refresh()
      if (!hasNormalPick && !died && typeof craft === 'function') {
        const pl = typeof planksFor === 'function' ? planksFor() : null
        if (have(/_planks$/) < 3 && pl && have(LOGS) > 0) await craft(pl, 4)
        if (have('stick') < 2 && typeof sticks === 'function') await sticks(2)
        if (have(/_planks$/) >= 3 && have('stick') >= 2) {
          await craft('wooden_pickaxe')
          if (typeof refresh === 'function') await refresh()
        }
      }
      return true
    }
    if (have('stone') > stoneBefore && have(COBBLE) === cobbleBefore) {
      if (await dropSilkGoldPick('')) {
        if (!have(/_pickaxe$/)) break
        continue
      }
      if (have('stone') >= stoneBefore + 3) {
        log('камень: добывается stone вместо булыжника (Шёлковое касание) — прекращаю бессмысленную копку')
        break
      }
    }
    if (safeStone && (m.code === 'DAMAGE' || m.status === 'interrupted')) { hurt = true; log(`камень: ${m.code || m.status} в забое — дальше своей лесенкой`); await act('surface', { timeoutSeconds: 40, hand: false, preferPillar: true }) }
    else if (m.detail && m.detail.dug) continue
    if (safeStone) {
      const ob = await act('observe', { radius: 7 })
      if ((Array.isArray(ob.detail && ob.detail.blocks) ? ob.detail.blocks : []).some(b => b && b.name === 'water')) { log('камень: вода рядом — лесенку копаю подальше от неё'); await awayFromWater(24); await sense(); if (sit.inWater) await leaveWater() }
    }
    const stoneBeforeDig = have('stone')
    const cobbleBeforeDig = have(COBBLE)
    const d = await act('dig_down', { mode: 'stairs', depth: firstPick ? 3 : 10, torchEvery: 0, timeoutSeconds: 180 })
    if (have('stone') > stoneBeforeDig && have(COBBLE) === cobbleBeforeDig && await dropSilkGoldPick(' в лестнице')) {
      if (!have(/_pickaxe$/)) break
    }
    const dWet = /вода (?:у|на) (-?\d+),(-?\d+),(-?\d+)/.exec(String((d.detail && d.detail.stopped) || ''))
    // Вода в своей же клетке (стою в луже) — «прочь от точки» не сдвигает: от видимой воды на сушу (owC2-03: 20 отказов на месте).
    const ownWet = dWet && state.pos && Math.hypot(+dWet[1] + 0.5 - state.pos.x, +dWet[3] + 0.5 - state.pos.z) < 1.5
    // W19 (w18-l2-ow slot-1): даже при steps >= 3, если лестница упёрлась в воду (затопленная пещера), а булыжника ещё не хватает —
    // не лезть mine stone в затопленную пещеру, а выйти наверх и отойти от воды!
    if (dWet && have(COBBLE) < want) {
      await sense()
      if (sit.inWater) await leaveWater()
      if (!sit.surface && dim() === 'overworld' && typeof toSurface === 'function') await toSurface()
      if (ownWet) await awayFromWater(24)
      else await awayFrom({ x: +dWet[1], z: +dWet[3] }, 20).catch(() => null)
      continue
    }
    if (d.detail && d.detail.steps) continue
    // «Digging aborted» — копку на первом же блоке сорвал крафт автопилота (деревянный меч, s8-base-2/4: +wooden_sword в том
    // же ответе), а не порода: ещё раз здесь же, а не разведка камня за 60 м (там — вода и ночь).
    if (/aborted/i.test(String((d.detail && d.detail.stopped) || '')) && i < 3) continue
    if (/У кирки осталось/.test(String((d.detail && d.detail.stopped) || ''))) {
      // W122/s11: даже короткая лестница проверяет тот же резерв на каждой ступени.
      // Сначала меняем кирку из рюкзака или видимых брёвен, пока не ушли от озера.
      if (have(COBBLE) >= 3) {
        await sticks(2)
        if (have('stick') >= 2 && await craft('stone_pickaxe')) continue
      } else {
        const boards = have('stick') >= 2 ? 3 : 5
        const logs = Math.ceil((boards - have(/_planks$/)) / 4) - have(LOGS)
        if (!triedLocalWood && logs > 0 && !known.portal && dim() === 'overworld' &&
            sit.surface && !sit.night && !sit.foes && !sit.inWater) {
          triedLocalWood = true
          const wood = await act('mine', { block: 'any_log', count: logs, radius: 32, dry: true, timeoutSeconds: 40 })
          if (died || strategyInterrupted || wood.status === 'interrupted') return
        }
        if (have(/_planks$/) < boards && have(LOGS)) {
          const plank = planksFor()
          if (plank) await craft(plank, boards - have(/_planks$/))
        }
        if (have(/_planks$/) >= boards) { await sticks(2); if (await craft('wooden_pickaxe')) continue }
      }
    }
    const e = await act('explore', { block: 'stone', radius: 48, stepDistance: 60, timeoutSeconds: 120 })
    if (!(e.detail && e.detail.found) || /уже видно/.test(String((e.detail && e.detail.note) || ''))) await walkAway(40, Math.PI / 2)
  }
  // Тупик дерева: булыжник есть, а палок нет или верстак потерян при <4 досок —
  // ни один этап больше дерева не берёт (кирка деревянная есть — этап wood не нужен).
  // W19 (w18-l2-ow slot-2): учитываем потерю верстака даже при stick >= 2 (4 палки, 2 доски, 0 верстака).
  const stoneNeedTableWood = !have('crafting_table') && have(/_planks$/) + 4 * have(LOGS) < 4
  const stoneNeedStickWood = have('stick') < 2 && !have(LOGS) && have(/_planks$/) < (have('crafting_table') ? 2 : 6)
  if (!have(PICK_STONE) && have(COBBLE) >= 3 && (stoneNeedTableWood || stoneNeedStickWood)) {
    await sense()
    if (stoneNeedTableWood) {
      await act('mine', { block: 'crafting_table', count: 1, radius: 12, dry: true, timeoutSeconds: 20 })
      if (typeof refresh === 'function') await refresh()
    }
    const stillNeedStoneWood = (!have('crafting_table') && have(/_planks$/) + 4 * have(LOGS) < 4) ||
      (have('stick') < 2 && !have(LOGS) && have(/_planks$/) < (have('crafting_table') ? 2 : 6))
    if (stillNeedStoneWood && !sit.night && dim() === 'overworld') {
      log('камень есть, верстака/досок на кирку нет — за брёвнами наверх')
      if (!sit.surface) await toSurface()
      await sense()
      if (sit.surface) await lumber(stoneNeedTableWood ? 4 : 2)
    }
  }
  await sticks(5)
  if (!have(PICK_STONE)) await craft('stone_pickaxe')
  // W28: при быстром пополнении для Ада сразу скрафтить запасную 2-ю каменную кирку (262 взмаха >= 260),
  // чтобы после возврата в Ад не срабатывал повторный AcquireNetherTools / ReturnHomeForSupply.
  if (known.portal && have(/^(stone|iron|diamond|netherite)_pickaxe$/) < 2 && have(COBBLE) >= 3 && have('stick') >= 2) {
    await craft('stone_pickaxe')
  }
  if (!have(/_sword$/)) await craft('stone_sword')
  if (!have(/_axe$/) && have(COBBLE) >= 11) await craft('stone_axe')
  if (!have('furnace') && have(COBBLE) >= 8) await craft('furnace')
  if (!known.lava && !known.portal) await act('observe', { radius: 48 })
})
defStage('food', () => foodShort() > 0, async () => {
  setHunting(true)
  const before = foodUnits()
  const origin = state.pos && { ...state.pos }
  const t0 = gameClock.now()
  try {
    // Из укрытия не выходили. Сохраняем цену повторного пути в Ад и не считаем охоту пустой.
    if (await foodRun() === 'night-deferred' && foodUnits() <= before) return
  } finally { setHunting(false); if (OW_DEEP && !known.portal) setFoodSpentMs(foodSpentMs + (gameClock.now() - t0)) }
  if (known.foodReturnSeconds && !died && dim() === 'overworld') {
    const moved = origin && state.pos && Math.hypot(origin.x - state.pos.x, origin.y - state.pos.y, origin.z - state.pos.z) >= 1
    // An inaccessible food step releases the remaining estimate; an actual ascent or search spends its game time.
    known.foodReturnSeconds = !moved && foodUnits() <= before && !strategyInterrupted ? 0
      : Math.max(0, known.foodReturnSeconds - (gameClock.now() - t0) / 1000)
  }
  if (foodUnits() > before) setFoodHuntEmpty(0)
  else if (!died && setFoodHuntEmpty(foodHuntEmpty + 1) === 2) log('охота пуста дважды подряд — железо пойдёт и при сытости ≥ 8 (в горах оно на склонах)')
})

// A failed approach is unavailable until its observed origin/source changes.
const fastIronAnchorFailed = new Set<string>()
async function fastIronAnchor () {
  if (process.env.ND_OW_FAST_DESCENT !== '1' || known.portal || dim() !== 'overworld' ||
      !sit.surface || nightHold() || !lavaSourceKnown || !surfaceLavaNear() || !state.pos || (known.lava.y ?? -64) < 50) return
  const q = known.lava, from = state.pos, distance = Math.hypot(q.x - from.x, q.z - from.z)
  // Surface strict owns footing/lava avoidance. Stop well before the remembered fluid cell.
  const walk = Math.max(0, distance - 12) / 2.5
  // Heuristic: relocate the shaft toward a proved lake before mining. This is
  // not a demonstrated net time saving; the strict route can still refuse it.
  if (distance <= 14) return
  const key = JSON.stringify([q, knownWater, Math.floor(from.x / 16), Math.floor(from.z / 16)])
  if (fastIronAnchorFailed.has(key)) return
  log(`быстрый спуск: эвристика у виденного озера, подход ≈ ${Math.round(walk)} с; сухая кромка перед шахтой`)
  const r = await act('goto', { x: q.x, z: q.z, range: 12, surface: 'strict',
    timeoutSeconds: Math.min(60, Math.max(10, Math.ceil(walk * 2))) })
  if (r.status === 'interrupted' || died || strategyInterrupted) return false
  await sense()
  if (r.status !== 'done' || !state.pos || Math.hypot(q.x - state.pos.x, q.z - state.pos.z) > 16) fastIronAnchorFailed.add(key)
}

defStage('iron', () => (!known.portal && have(/bucket$/) < portalBuckets()) ||
  (!!known.portal && rodsNow() >= 7 && !have(PICK_IRON)) ||
  (!!known.portal && fightGearWanted && rodsNow() < 7 && !fightReady() && ironRuns < 8) ||
  (!known.portal && castSurfaceFailed && !have(PICK_IRON)) ||
  (!known.portal && !have(/bucket$/)), async (portalOnly = false) => {
  ironRuns++
  const fastKit = process.env.ND_OW_FAST_KIT === '1' && !known.portal
  // ND_OW_KIT_PICK=1 (координатор/ne 21.10): набор Ада — 7 железа (ведро 3 + огниво 1 + кирка 3): золотые блоки бастиона берёт только
  // железная кирка (minecraft-data 1.21.11 gold_block harvestTools), без неё бастион — лишь сундуки (~2.5 слитка), жемчуга нет. С колодцем
  // 3 слитка — минуты, этап железа их добирает в том же спуске, кирка — сразу (spendIron: кирка раньше щита).
  const kitPick = process.env.ND_OW_KIT_PICK === '1' && !known.portal && dim() === 'overworld' && !have(PICK_IRON)
  // ND_OW_KIT_SHIELD=1 (blz 21.10): +1 слиток на щит (6 досок) — без щита иссушители крепости: 7 смертей на 60 прогонов, со щитом 0 из 8.
  // Восьмым слитком после кирки (кирка важнее: золотые блоки бастиона); по цене — минута-две добычи в том же спуске.
  const kitShield = process.env.ND_OW_KIT_SHIELD === '1' && !known.portal && dim() === 'overworld' && !have('shield') && !shieldOn()
  if (!known.portal && (have('raw_iron') || have('iron_ingot') >= 3)) {
    const buckets = have(/bucket$/)
    // W17C (w17b-l2-ow slot-2): on surface with carried raw_iron and no fuel, grab 3 logs before smeltAll so smelting succeeds immediately.
    if (have('raw_iron') && !have(/^(coal|charcoal)$/) && have(LOGS) < 2 && have(/_planks$/) < 4 && !sit.night) {
      await sense()
      if (sit.surface && !sit.night && !died && !strategyInterrupted) await lumber(3)
    }
    if (have('raw_iron')) await smeltAll('raw_iron', 'iron_ingot', { fetchCoal: true, max: ironToSmelt() })
    await spendIron()
    if (!(castSurfaceFailed && !have(PICK_IRON)) && !(kitPick && !have(PICK_IRON)) &&
        (have(/bucket$/) > buckets || (have(/bucket$/) && lighter()))) return
  }
  const ironBase = known.portal
    ? Math.max(3, (have(PICK_IRON) ? 0 : 3) + ((have(/bucket$/) || have('water_bucket')) ? 0 : 3) +
      (fightGearWanted ? (worn('torso') ? 0 : 8) + (worn('legs') ? 0 : 7) + (worn('head') ? 0 : 5) + (shieldOn() ? 0 : 1) : 0))
    : 3 * portalBuckets() + 1 + ((castSurfaceFailed && !have(PICK_IRON)) || kitPick ? 3 : 0) + (kitShield ? 1 : 0)
  let want = ironBase
  if (!portalOnly && !fastKit) for (const item of ['iron_chestplate', 'iron_leggings', 'iron_helmet', 'iron_boots']) {
    if (worn(ARMOR_SLOT[item.split('_').pop()])) continue
    const g = gearWorth(item)
    if (g.missing) { log(g.line); if (g.take) want += ARMOR_COST[item] }
  }
  const ironNow = () => have(/^(raw_iron|iron_ingot)$/) + Math.floor(have('iron_nugget') / 9) + 9 * have('iron_block') + 9 * have('raw_iron_block') +
    (!known.portal ? 3 * Math.min(portalBuckets(), have(/bucket$/)) + (lighter() ? 1 : 0) : 0) +
    (kitShield && (have('shield') || shieldOn()) ? 1 : 0) + (kitPick && have(PICK_IRON) ? 3 : 0)
  // W17B (P1 speed): optional 8th shield ingot must never force a 48-block descent or an 8-9 min snake loop
  // once the core kit (bucket + lighter + iron pickaxe) is already collected (w17a-l2-ow slots 3 & 4).
  const coreWant = !known.portal && kitShield ? Math.max(0, want - 1) : want
  const portalCore = 3 * portalBuckets() + 1
  const confirmedSkyLava = typeof skyLavaSeen !== 'undefined' && !!skyLavaSeen && !skyLavaSeen.hint
  const useMemory = process.env.ND_OW_IRON_MEMORY !== '0' && dim() === 'overworld'
  await sense()
  if (weakAndHungry()) { log(`хп ${Math.round(state.health ?? 0)} и еды нет — вниз не иду, сначала охота`); return }
  if (!owFastTrack()) await cook()
  if ((state.food ?? 20) < 18 && have(FOOD)) await act('eat')
  if (useMemory) {
    await mineSeenAll('iron_ore,deepslate_iron_ore', 24, () => want - ironNow())
    if (died || strategyInterrupted) return
  }
  if (OW_DEEP && !known.portal && ironNow() < want && sit.surface && !sit.night && dim() === 'overworld') {
    const high = y() > 90
    for (let k = 0; k < (high ? 2 : 1) && ironNow() < want && !died; k++) {
      const m = await act('mine', { block: 'iron_ore', count: want - ironNow(), radius: high ? 32 : 24, timeoutSeconds: high ? 90 : 60 })
      if (!(m.detail && m.detail.dug)) break
    }
    if (have(/^(coal|charcoal)$/) < 4) await act('mine', { block: 'coal_ore', count: 6, radius: 24, timeoutSeconds: 60 })
  } else if (ironNow() < want && sit.surface && !sit.night && dim() === 'overworld') {
    for (let k = 0; k < 4 && ironNow() < want && !died; k++) {
      const m = await act('mine', { block: 'iron_ore', count: want - ironNow(), radius: 48, timeoutSeconds: 180 })
      if (m.detail && m.detail.dug) continue
      await sense()
      if (sit.night) break
      // ND_OW_IRON_WANDER=0 — поверху только видимая руда, без слепых 120-секундных ходов (21.10 3292…: 2 мин впустую, потом штрек).
      if (process.env.ND_OW_IRON_WANDER === '0') break
      const e = await act('explore', { block: 'iron_ore', radius: 48, stepDistance: 60, timeoutSeconds: 120 })
      if (!(e.detail && e.detail.found)) break
    }
    if (have(/^(coal|charcoal)$/) < 4) await act('mine', { block: 'coal_ore', count: 6, radius: 32, timeoutSeconds: 90 })
  }
  if (died) return
  if (!owFastTrack() && ironNow() < want && y() > 24 && have(/_bed$/)) {
    await sense()
    await readMemory()
    const sb = known.spawnBed
    if (dim() === 'overworld' && (!sb || Math.hypot(sb.x - state.pos.x, sb.z - state.pos.z) > 48)) {
      await act('sleep', { mode: 'spawn', why: 'у шахты за железом' })
    }
  }
  // Дерева на глубину: при fastKit без угля берём 6 брёвен (24 доски: верстак + палки/кирки + топливо на плавку 7 слитков
  // прямо на y=16, без 10-минутного голодания по топливу как в w17c-l2-ow slot-2); при угле хватает 4 брёвен.
  const woodFloor = fastKit ? (have(/^(coal|charcoal)$/) >= 2 ? 4 : 6) : process.env.ND_ROUTE === '1' && stage === 'route' && process.env.ND_ROUTE_IRONWOOD !== '0' ? 4 : 6
  if (ironNow() < want && y() > 24 && (fastKit ? woodNow() < woodFloor : !(OW_DEEP && woodNow() >= woodFloor))) { await sense(); if (sit.surface && !sit.night) await lumber(fastKit ? woodFloor : 8) }
  if (!owFastTrack() && OW_DEEP && !known.portal && ironNow() < want && y() > 24 && foodUnits() < FOOD_STOCK + 2) await quickHunt()
  if (OW_DEEP && !known.portal && ironNow() < want && y() > 24 && !skyLavaSeen) await surfaceLavaSurvey()
  if (OW_DEEP && !known.portal && ironNow() < want && y() > 24 && !have('water_bucket')) {
    await sense()
    if (sit.surface) {
      const o = await act('observe', { radius: 48 })
      const w = (Array.isArray(o.detail && o.detail.blocks) ? o.detail.blocks : []).find(b => b && b.name === 'water' && b.nearest)
      setShaftWaterSeen(w ? w.nearest : null)
    }
  }
  // Mine visible and remembered iron before choosing a new shaft. No seed/hidden-ore input.
  if (ironNow() < want && y() > 24) {
    const anchor = await fastIronAnchor()
    if (anchor === false || died || strategyInterrupted) return
  }
  if (ironNow() < want && y() > 24 && (await earlyFlint() === false || died || strategyInterrupted)) return
  // W125/s17: руда у обхода пещеры на Y34 увела с Y16 обратно наверх. Добираем её ещё по пути вниз.
  const bastionPick = portalOnly && !!known.portal && !have(PICK_IRON)
  const visibleLegs = process.env.ND_IRON_VISIBLE_LEGS === '1' && (!known.portal || bastionPick) && dim() === 'overworld'
  const ironLook = process.env.ND_OW_IRON_LOOK === '1' && dim() === 'overworld' ? () => want - ironNow() : null
  const beforeDescendPos = state.pos ? { x: state.pos.x, y: state.pos.y, z: state.pos.z } : null
  const wetColumn = () => dim() === 'overworld' && state.pos && y() >= 50
    ? `water:${Math.floor(state.pos.x)},${Math.floor(state.pos.z)}` : null
  const firstColumn = wetColumn()
  const failedHere = firstColumn && ironBlocked.has(firstColumn)
  let liftedColumn = failedHere ? firstColumn : null
  let descendErr = ''
  if (failedHere) descendErr = 'повтор над мокрым колодцем'
  else if (ironNow() < coreWant && y() > 24) {
    try {
      const stop = await descend(16, { wetCluster: dim() === 'overworld', ironLook,
        ...(visibleLegs ? { oreRemaining: () => want - ironNow() } : {}) })
      if (stop === 'needStonePick' || stop === 'interrupted') return
      if (stop === 'mobBlocked') {
        log(`железо: спуск упёрся в пещеру с мобами на y ${Math.round(y())} — не пробиваю вниз в пачку мобов`)
        return
      }
    } catch (e) {
      const msg = String((e && e.message) || e)
      if ((e && e.stopCampaign) || !/не смог отойти от воды/.test(msg)) throw e
      descendErr = msg
      if (wetColumn()) ironBlocked.add(wetColumn())
      log(`железо: спуск прервался (${descendErr.slice(0, 100)}) — пробую пробить выход штреком вбок`)
    }
  }
  if (died) return
  // W17 / W17C (slot-1 open-sky 1x1 pit + slot-2 high-Y stop): if descend(16) threw (e.g. awayFrom failed in a pit)
  // or aborted high without horizontal escape, tunnel 8 blocks laterally (even if sit.surface is true inside an open pit!)
  // and re-descend toward y=16 instead of looping on goto:FAILED at the same cell.
  const stuckInPit = !!descendErr || (!!beforeDescendPos && !!state.pos && y() > 28 &&
    Math.hypot(state.pos.x - beforeDescendPos.x, state.pos.z - beforeDescendPos.z) < 3)
  for (let retry = 0; retry < 2 && dim() === 'overworld' && ironNow() < coreWant && y() > 28 && (!sit.surface || stuckInPit) && !died && !strategyInterrupted; retry++) {
    // Вверх по тому же колодцу не считается выходом. При повторном заходе
    // меняем пару направлений, даже если четыре пробных штрека дали полный круг.
    const shiftDir = ['east', 'south', 'west', 'north'][(ironLeg + retry + (failedHere ? 2 * (ironRuns - 1) : 0)) % 4]
    const fromColumn = wetColumn()
    const shiftPos0 = state.pos ? { x: state.pos.x, y: state.pos.y, z: state.pos.z } : null
    log(`железо: спуск встал высоко (y ${Math.round(y())}) — смещаюсь на 8 бл. (${shiftDir}) и до-спускаюсь к y 16`)
    const shShift = await act('tunnel', { direction: shiftDir, length: 8, torchEvery: have('torch') ? 8 : 0, timeoutSeconds: 60 })
    if (died || strategyInterrupted) return
    const shiftStopped = String((shShift?.detail && shShift.detail.stopped) || '')
    const shiftMobBlocked = /блоках (?:впереди|снизу|сверху)|дойдёт до меня|колодец бросаю/.test(shiftStopped)
    const hasShieldShift = have('shield') > 0 || /shield/.test(JSON.stringify(state.offHand || ''))
    if (shiftMobBlocked && !hasShieldShift && ((shShift?.detail && shShift.detail.walked) || 0) < 3) {
      log(`железо: боковой штрек (${shiftDir}) упёрся в моба без щита (${shiftStopped.slice(0, 60)}) — вниз здесь не бурю`)
      continue
    }
    // W78 (w77-l3-fullrun slot-1: 140 min trapped at (16,58,0) where all 4 horizontal tunnel dirs stopped with
    // "не смог шагнуть в X,58,Z" and surface returned "и так на y=58"): if horizontal tunnel made <1 bl. progress,
    // immediately unclip via unstuck and lift 4 blocks up via tunnel up before re-descending!
    const shiftMoved = shiftPos0 && state.pos ? Math.hypot(state.pos.x - shiftPos0.x, state.pos.z - shiftPos0.z) : 1
    if (shiftMoved < 1 && !died && !strategyInterrupted) {
      log(`железо: штрек (${shiftDir}) не сдвинул с места (${Math.round(state.pos?.x ?? 0)},${Math.round(state.pos?.y ?? 0)},${Math.round(state.pos?.z ?? 0)}) — пробую unstuck и подъём на 4 бл. из ямы`)
      // W137/s14: без цели unstuck пропускал прыжок, обход и расчистку.
      const toward = {
        x: Math.floor(shiftPos0.x) + (shiftDir === 'east' ? 8 : shiftDir === 'west' ? -8 : 0),
        z: Math.floor(shiftPos0.z) + (shiftDir === 'south' ? 8 : shiftDir === 'north' ? -8 : 0)
      }
      await act('unstuck', toward)
      if (died || strategyInterrupted) return
      const afterUnstuck = shiftPos0 && state.pos ? Math.hypot(state.pos.x - shiftPos0.x, state.pos.y - shiftPos0.y, state.pos.z - shiftPos0.z) : 1
      if (afterUnstuck < 1 && have(/_pickaxe$/) > 0 && (!fromColumn || liftedColumn !== fromColumn)) {
        liftedColumn = fromColumn
        await act('tunnel', { direction: 'up', length: 4, timeoutSeconds: 30 })
        if (died || strategyInterrupted) return
      }
      const sameColumn = () => state.pos && Math.floor(state.pos.x) === Math.floor(shiftPos0.x) &&
        Math.floor(state.pos.z) === Math.floor(shiftPos0.z)
      if (sameColumn()) {
        await act('goto', { ...toward, range: 2, timeoutSeconds: 20, bridge: false, descent: false, pathWait: true, unstuck: true })
        if (died || strategyInterrupted) return
        if (sameColumn()) {
          log('железо: после подъёма остался в той же колонне — меняю направление')
          continue
        }
      }
    }
    if (fromColumn && state.pos && (Math.floor(state.pos.x) !== Math.floor(shiftPos0.x) ||
        Math.floor(state.pos.z) !== Math.floor(shiftPos0.z))) ironBlocked.delete(fromColumn)
    try {
      const stop = await descend(16, { wetCluster: true, ironLook, ...(visibleLegs ? { oreRemaining: () => want - ironNow() } : {}) })
      if (stop === 'needStonePick' || stop === 'mobBlocked' || stop === 'interrupted') return
    } catch (e) {
      const msg = String((e && e.message) || e)
      if ((e && e.stopCampaign) || !/не смог отойти от воды/.test(msg)) throw e
      if (wetColumn()) ironBlocked.add(wetColumn())
      log(`железо: повторный спуск встал (${msg.slice(0, 100)})`)
    }
  }
  if (died) return
  if (ironLook && ironLook() > 0 && y() < 56) {
    await act('mine', { block: 'iron_ore,deepslate_iron_ore', count: Math.min(8, ironLook()), radius: 32, dry: true, timeoutSeconds: 120 })
    if (died || strategyInterrupted) return
  }
  // ND_OW_FLINT_BELOW: внизу колодца/у пещеры видимый гравий — сразу (кремень нужен набору так же, как железо; потом — штреки
  // FLINT_BELOW или ночь). Невидимый — отказ сразу, без хода.
  if (process.env.ND_OW_FLINT_BELOW === '1' && !known.portal && dim() === 'overworld' && y() < 56 && !lighter() && !have('flint') && !have('gravel')) {
    await act('mine', { block: 'gravel', dry: true, count: 3, radius: 24, timeoutSeconds: 30 })
    if (died || strategyInterrupted) return
  }
  if (OW_DEEP && OW_HEAR && !known.portal && y() < 40) await listenForLava('низ колодца')
  if (OW_DEEP && ironNow() < want) await act('mine', { block: 'iron_ore,deepslate_iron_ore', count: want - ironNow(), radius: process.env.ND_IRON_WIDE !== '0' ? 24 : 14, timeoutSeconds: 120 })
  if (died) return
  await lightUp()
  const ironDir = n => ['north', 'east', 'south', 'west'][n % 4]
  // После обхода обрыва на три блока выше доступны новые направления.
  const ironCell = () => state.pos ? `${Math.floor(state.pos.x)},${Math.floor(state.pos.y)},${Math.floor(state.pos.z)}` : ''
  // Штрек 32 оставлял раннюю виденную руду за радиусом добора 24; между короткими частями — mineSeenAll.
  const ironLegLength = visibleLegs ? 16 : 32
  let boxedLegs = 0
  // ND_OW_IRON_SNAKE=1: змейка вместо квадрата. Север, восток, юг, запад по 32 возвращали тело в начало, и пятое колено шло по своему
  // же штреку (owR37-10: «восток 32» второй раз — 0 руды, 0 вскрытого); змейка — север 32, восток 3, юг 32, восток 3…: каждое колено
  // по новой породе, параллельные штреки через 2 блока — стены между ними видны из обоих.
  const snake = process.env.ND_OW_IRON_SNAKE === '1'
  let snakeMaxX = snake && state.pos ? Math.floor(state.pos.x) : -Infinity
  let snakeZeroDigStreak = 0
  const maxShieldLegs = (confirmedSkyLava || y() > 24) ? 0 : 2
  let shieldExtraLegs = 0
  let portalCoreExtraLegs = 0
  // W160 (w159-l3-fullrun s4@65->127m: MineBastionIron at y=-54 burned all 4 stone_pickaxes to 0 in deepslate where
  // iron ore is ultra-rare, stranding bot bare-handed 120 bl. underground for 45 min!):
  // below ore_iron_middle (y < -24) with an already-lit portal, cap strip-mine to 4 legs and stop at pickLeft < 180!
  const deepPortalIron = !!known.portal && dim() === 'overworld' && y() < -24
  const maxSnakeLegs = deepPortalIron ? 4 : (dim() === 'overworld' && y() > 28 ? 4 : (snake ? 28 : 14 * 32 / ironLegLength))
  for (let i = 0; i < maxSnakeLegs && ironNow() < want; i++) {
    if (deepPortalIron && (sit.pickLeft ?? 0) < 180) {
      log(`железо у глубокого портала (y=${Math.round(y())}): берегу кирки (${sit.pickLeft ?? 0} < 180) — не выжигаю в глубинном сланце`)
      break
    }
    if (!known.portal && kitShield && ironNow() >= coreWant) {
      if (shieldExtraLegs >= maxShieldLegs) {
        log(`железо: ядро набора собрано (${ironNow()}/${coreWant}), за доп. слитком на щит дальше не копаю (колен сверх ядра: ${shieldExtraLegs})`)
        break
      }
      shieldExtraLegs++
    }
    // W23 (w22-l2-ow slot-2/3/4) + W77 (w76-l3-fullrun slot-4): once portalCore (4 ingots: bucket + lighter) is collected,
    // allow up to 4 short snake legs (2 drifts + 2 connectors ≈ 30s) to finish iron_pickaxe before smelting so the bot
    // enters Nether with iron_pickaxe for bastion gold instead of bouncing back via ReturnHomeForSupply!
    if (!known.portal && !castSurfaceFailed && kitPick && ironNow() >= portalCore && ironNow() < coreWant) {
      const extraPickCap = y() <= 24 ? 6 : 4
      if (portalCoreExtraLegs >= extraPickCap) {
        log(`железо: база портала собрана (${ironNow()}/${portalCore}), за необязательной железной киркой больше ${extraPickCap} колен не копаю — иду плавить`)
        break
      }
      portalCoreExtraLegs++
    }
    if (!known.portal && confirmedSkyLava && i >= 12 && ironNow() >= portalCore) {
      log(`железо: у виденного озера есть база портала (${ironNow()}/${want}) после ${i} колен — иду плавить и лить`)
      break
    }
    await recoverGuard()
    if (died) return
    if (useMemory) {
      await mineSeenAll('iron_ore,deepslate_iron_ore', 24, () => want - ironNow())
      if (died || strategyInterrupted) return
      if (ironNow() >= want) break
    }
    // W3-4 (слот 4): в змейке не разгружаться сразу после 3-блокового восточного перехода — на тупиковом
    // отростке pack tidy отшагивал на 3 бл. назад на запад и возвращал бота в старый N/S штрек (247 пустых колен).
    const nextIsConnector = snake && (ironLeg % 2 === 1)
    if (!snake || nextIsConnector || (sit.free ?? 36) < 2) {
      const xBeforeTidy = state.pos ? Math.floor(state.pos.x) : null
      await unclutter()
      if (snake && xBeforeTidy !== null && xBeforeTidy > snakeMaxX) snakeMaxX = xBeforeTidy
    }
    await spares()
    await sense()
    // W19 (w18-l2-ow slot-2): учитываем потерю верстака при <4 досок даже при наличии палок (4 палки, 2 доски, 41 удар кирки).
    const missingTableWood = !have('crafting_table') && have(/_planks$/) + 4 * have(LOGS) < 4
    const missingStickWood = have('stick') < 2 && have(/_planks$/) < 2 && !have(LOGS)
    if ((sit.pickLeft ?? 0) < 120 && (missingTableWood || missingStickWood)) {
      if (missingTableWood) {
        await act('mine', { block: 'crafting_table', count: 1, radius: 12, dry: true, timeoutSeconds: 20 })
        if (typeof refresh === 'function') await refresh()
      }
      const stillCantCraft = (!have('crafting_table') && have(/_planks$/) + 4 * have(LOGS) < 4) ||
        (have('stick') < 2 && have(/_planks$/) < 2 && !have(LOGS))
      if (stillCantCraft) {
        log(`кирке осталось ${sit.pickLeft ?? 0} ударов, ${!have('crafting_table') ? 'верстака и досок' : 'палок'} нет — наверх за деревом, пока есть чем копать`)
        // Ночью наверх за деревом — под мобов: кирку беречь, внизу ждать рассвета (главный цикл держит ночь).
        if (nightHold()) { log('ночь — за деревом с рассветом, кирку берегу'); break }
        if (await toSurface()) { await nightGuard(); await lumber(10); await spares(300) }
        break
      }
    }
    // Две части по 16 сохраняют прежний поворот через 32 блока и область поиска.
    const legNo = ironLeg++
    let tdir = snake ? (legNo % 2 ? 'east' : Math.floor(legNo / 2) % 2 ? 'south' : 'north') : ironDir(Math.floor(legNo * ironLegLength / 32))
    let legLength = snake && legNo % 2 ? 3 : ironLegLength
    // W3-4: если тело снесло западнее уже пройденной полосы змейки — продвинуться на восток в новую породу.
    if (snake && legNo % 2 === 0 && state.pos && snakeMaxX > -Infinity && Math.floor(state.pos.x) < snakeMaxX) {
      tdir = 'east'
      legLength = Math.min(12, Math.max(3, snakeMaxX - Math.floor(state.pos.x) + 3))
    }
    if (state.pos) {
      const here = ironCell()
      for (let k = 0; k < 4 && ironBlocked.has(`${here}:${tdir}`); k++) tdir = ['north', 'east', 'south', 'west'][(['north', 'east', 'south', 'west'].indexOf(tdir) + 1) % 4]
      // ND_OW_TUNNEL_BRIDGE=1: из этой клетки не пошёл ни один из четырёх штреков (D0-04: вода со всех сторон, 14 пустых колен
      // за минуту) — подняться на 3 и вести штреки оттуда; дважды не вышло — этап кончаю, а не кручу те же отказы.
      if (process.env.ND_OW_TUNNEL_BRIDGE === '1' && ironBlocked.has(`${here}:${tdir}`)) {
        if (++boxedLegs > 2) { log('штреки: из этой клетки все четыре стороны отказали — этап железа здесь кончаю'); break }
        log('штреки: все четыре стороны отказали — поднимаюсь на 3 и веду оттуда')
        await act('tunnel', { direction: 'up', length: 3, timeoutSeconds: 30 })
        if (died || strategyInterrupted) return
        continue
      }
    }
    const tFrom = ironCell()
    // W197 (w196-l3/s4@22.2m Creeper 2 bl. after flee:TACTICAL -> immediately started tunnel(east, 3) -> blown up):
    // before starting a tunnel leg, verify no Creeper is right beside us (<=6 bl.) — break distance first!
    const crOrderIron = (sit.fight && Array.isArray(sit.fight.order)) ? sit.fight.order : []
    const creeperRightHere = !sit.surface && (
      (sit.first?.name === 'creeper' && (sit.first.dist ?? 99) <= 6) ||
      crOrderIron.some(o => o && o.name === 'creeper' && (o.dist ?? 99) <= 6)
    )
    if (creeperRightHere && !died) {
      log('штрек: крипер всё ещё ≤6 бл. — не начинаю tunnel в упор, рву дистанцию (flee)')
      await act('flee', { timeoutSeconds: 15 })
      if (!died && typeof sense === 'function') await sense()
      continue
    }
    const t = await act('tunnel', { direction: tdir, length: legLength, torchEvery: have('torch') ? 8 : 0, timeoutSeconds: 300 })
    // У обрыва закрыто продолжение от последнего шага, сам пройденный штрек доступен.
    if (t.detail?.noFooting && state.pos) ironBlocked.add(`${ironCell()}:${tdir}`)
    else if (t.detail && t.detail.stopped && !(t.detail.walked > 0)) ironBlocked.add(`${tFrom}:${tdir}`)
    if (snake && state.pos && Math.floor(state.pos.x) > snakeMaxX) snakeMaxX = Math.floor(state.pos.x)
    if (await mobInTheWay(t)) continue
    const walkedEmptyOld = snake && t.detail && !t.detail.noFooting && t.detail.dug === 0 && (t.detail.walked ?? 0) > 0
    if (walkedEmptyOld) {
      snakeZeroDigStreak++
      if (snakeZeroDigStreak >= 2) {
        snakeZeroDigStreak = 0
        log('штреки: два пустых колена по старому ходу — смещаюсь на 9 бл. на восток в свежую породу')
        const br = await act('tunnel', { direction: 'east', length: 9, torchEvery: have('torch') ? 8 : 0, timeoutSeconds: 180 })
        if (died || strategyInterrupted) return
        if (state.pos && Math.floor(state.pos.x) > snakeMaxX) snakeMaxX = Math.floor(state.pos.x)
        if (useMemory) await mineSeenAll('iron_ore,deepslate_iron_ore', 24, () => want - ironNow())
        if (br.detail && br.detail.need) break
        continue
      }
    } else if (t.detail && (t.detail.dug ?? 0) > 0) {
      snakeZeroDigStreak = 0
    }
    if (OW_DEEP && OW_HEAR && !known.portal) await listenForLava('штрек за железом')
    if (useMemory) await mineSeenAll('iron_ore,deepslate_iron_ore', 24, () => want - ironNow())
    else { await mineSeenAll('iron_ore'); await mineSeenAll('deepslate_iron_ore') }
    // Портальный набор — железо и кремень: гравий видимый в штреке — сейчас, а не поиском поверху на рассвете (g3-s2-1 14.10:
    // ночь в коробке с 4 железом без кремня, на рассвете гравий и деревня — смерть от зомби).
    if (bastionPick && ironNow() >= want) break
    if (portalOnly && !have('flint') && !lighter()) await mineSeenAll('gravel', 16)
    if (portalOnly && ironNow() >= want && (have('flint') || lighter())) break
    if (OW_DEEP && !known.portal && !have('water_bucket')) await bucketOnTheWay(t)
    const hasReportedOres = !!(t.detail && Array.isArray(t.detail.ores))
    const sawIronInTunnel = hasReportedOres && t.detail.ores.some(o => o && /iron_ore/.test(String(o.name || '')))
    const skipRedundantMine = hasReportedOres && !sawIronInTunnel && ((snake && legLength <= 4) || walkedEmptyOld)
    if (ironNow() < want && !skipRedundantMine) await act('mine', { block: 'iron_ore,deepslate_iron_ore', count: Math.min(8, want - ironNow()), radius: OW_DEEP ? (process.env.ND_IRON_WIDE !== '0' ? 24 : 16) : 32, timeoutSeconds: 150 })
    if ((!known.lava || OW_DEEP) && !known.portal) await act('observe', { radius: 32 })
    if (have(/^(coal|charcoal)$/) < 12) {
      // W129/s2: за углём с Y16 ушли на Y31. Если света хватит на следующий штрек,
      // берём только уголь рядом. Топливо для найденного железа отдельно доберёт smeltAll.
      const litLeg = have('torch') * 8 >= ironLegLength
      await mineSeenAll('coal_ore', bastionPick && litLeg ? 5 : 24)
    }
    if (!have('flint') && !lighter() && !skipRedundantMine) await act('mine', { block: 'gravel', dry: true, count: 8, radius: 16, timeoutSeconds: 90 })
    await torches()
    if (t.detail && t.detail.need) {
      const needPickTable = t.detail.need.what === 'кирка' && !have('crafting_table') && have(/_planks$/) + 4 * have(LOGS) < 4
      if (needPickTable && !nightHold() && !died) {
        await act('mine', { block: 'crafting_table', count: 1, radius: 12, dry: true, timeoutSeconds: 20 })
        if (typeof refresh === 'function') await refresh()
        if (!have('crafting_table') && !died && await toSurface()) { await nightGuard(); await lumber(10); await spares(300) }
      }
      break
    }
    // Золото в верхнем мире не ищу (пользователь 14.10: «если золота нет в основном мире, то тратить время на его поиски — тупим»):
    // золото на броню и бартер берётся в Аду, здесь — только попутно из построек. Штреки кончаются по железу.
    if (i >= (known.portal ? 1 : 4) && ironNow() >= (known.portal ? want : 8)) break
  }
  const keepFuelLogs = have('crafting_table') ? 1 : 2
  const surplusPlanksIron = Math.max(0, have(LOGS) * 4 + have(/_planks$/) - keepFuelLogs * 4)
  const needsFuelDetour = !(process.env.ND_OW_PLANK_FUEL === '1' && surplusPlanksIron * 1.5 >= ironToSmelt()) && woodNow() < 6
  if (have('raw_iron') && !have(/^(coal|charcoal)$/) && needsFuelDetour && ironToSmelt() > 0) {
    await smeltAll('raw_iron', 'iron_ingot', { fetchCoal: true, max: ironToSmelt() })
    if (have('raw_iron') && ironToSmelt() > 0 && !died && !strategyInterrupted) {
      await sense()
      if (sit.night && !sit.surface) {
        // W4-4c: ночью под землёй не лезть наверх за деревом под мобов (слот 1 +18м) — короткий штрек за углём на глубине.
        await act('tunnel', { direction: ['north', 'east', 'south', 'west'][ironLeg % 4], length: 12, torchEvery: have('torch') ? 8 : 0, timeoutSeconds: 120 })
        await mineSeenAll('coal_ore,deepslate_coal_ore', 24)
        if (have(/^(coal|charcoal)$/) > 0) await smeltAll('raw_iron', 'iron_ingot', { fetchCoal: false, max: ironToSmelt() })
      } else if (!nightHold() && await toSurface()) {
        await nightGuard(); await lumber(12)
      }
    }
  }
  // W24 (w23-l2-ow slot-4) + W77: if spare raw_iron is already in hand, smelt enough for iron_pickaxe (+3)
  // and/or a shield (+1) so spendIron() crafts iron_pickaxe right here before casting!
  const baseSmelt = ironToSmelt()
  const kitCostLeft = !known.portal ? 3 * Math.max(0, portalBuckets() - have(/bucket$/)) + (lighter() ? 0 : 1) : 0
  const ingotsAfterBase = have('iron_ingot') + Math.min(have('raw_iron'), baseSmelt)
  const hasIronPickNow = have(/^(iron|diamond|netherite)_pickaxe$/) > 0
  const extraPickSmelt = !known.portal && !hasIronPickNow && Number.isFinite(baseSmelt) &&
    ingotsAfterBase < kitCostLeft + 3 && have('iron_ingot') + have('raw_iron') >= kitCostLeft + 3
    ? Math.max(0, (kitCostLeft + 3) - ingotsAfterBase) : 0
  const hasShieldNow = typeof shieldOn === 'function' ? shieldOn() : have('shield') > 0
  const ingotsAfterPick = ingotsAfterBase + extraPickSmelt
  const extraShieldSmelt = !known.portal && !hasShieldNow && Number.isFinite(baseSmelt) &&
    ingotsAfterPick < kitCostLeft + (hasIronPickNow ? 1 : 4) && have('raw_iron') >= baseSmelt + extraPickSmelt + 1 &&
    (have(/_planks$/) + 4 * have(LOGS) >= 6) ? 1 : 0
  await smeltAll('raw_iron', 'iron_ingot', { fetchCoal: true, max: baseSmelt + extraPickSmelt + extraShieldSmelt })
  await spendIron()
  await smeltAll('raw_gold', 'gold_ingot')
  if (known.portal && !goldOn() && have('gold_ingot') >= 4) await wearGold()
})

defStage('water', () => have(/^bucket$/) > 0 && !have('water_bucket') && !known.portal, async () => {
  await sense()
  const local = await kitWaterHere()
  if (local || local === null) return
  if (OW_DEEP && !sit.surface && y() < 50) {
    const viaShaft = surfaceShaftNear() && !!shaftWaterSeen
    // W5-1a: cap underground water search to at most 2 quick legs so we never burn 25 min tunneling underground;
    // if water isn't immediately available below, climb straight to the surface for abundant surface water.
    if (await deepWater({ legs: 2 })) return
    if (viaShaft && !died && await waterViaShaft()) return
    if (!died && !have('water_bucket')) {
      setWaterDeepFailAt(gameClock.now())
      log('вода глубоко: за 2 штрека не нашлась — выхожу наверх за поверхностной водой')
    }
  }
  for (let i = 0; i < 6 && !have('water_bucket'); i++) {
    await recoverGuard()
    if (died) return
    const r = await act('bucket', { fluid: 'water', radius: 32 })
    if (have('water_bucket')) break
    if (r.detail && r.detail.need) break
    // W167 (w166 s1@18..22m): if bucket repeatedly misses on an obstructed shoreline ("черпак мимо"),
    // sidestep 8 bl. along the shore instead of retrying the exact same 6 blocked cells.
    if (sit.surface && /черпак мимо/.test(String(r.detail?.stopped || '')) && !died) {
      await walkAway(8, Math.PI / 2)
      await sense()
    }
    if (!(await toSurface())) break
    await nightGuard()
    const r2 = await act('bucket', { fluid: 'water', radius: 32 })
    if (have('water_bucket') || (r2.detail && r2.detail.need)) break
    if ((sit.night || sit.dusk) && await nightWaterLeg()) return
    // ND_OW_WATER_MEMORY=1: вода, увиденная раньше (knownWater — ближайшая из обзоров), — сперва к ней, а не слепой разведкой
    // (owC2-05: после набора на +15 вода не нашлась до +40 — 150-секундные разведки с новой точки, озеро у спавна осталось позади).
    const waterKey = knownWater && `${knownWater.x},${knownWater.y},${knownWater.z}`
    const legKey = waterKey && state.pos && `${waterKey}:${Math.floor(state.pos.x / 8)},${Math.floor(state.pos.z / 8)}`
    if (process.env.ND_OW_WATER_MEMORY === '1' && knownWater && state.pos && !waterMemoryTried.has(waterKey) && !waterMemoryTried.has(legKey) &&
        Math.hypot(knownWater.x - state.pos.x, knownWater.z - state.pos.z) > 8 && Math.hypot(knownWater.x - state.pos.x, knownWater.z - state.pos.z) < 320) {
      const target = { ...knownWater }
      const before = Math.hypot(target.x - state.pos.x, target.z - state.pos.z)
      log(`вода: видел у ${knownWater.x},${knownWater.y},${knownWater.z} — иду туда`)
      const trip = await act('goto', { x: target.x, z: target.z, range: 6, surface: 'strict', timeoutSeconds: 120 })
      if (died || strategyInterrupted || trip.status === 'interrupted') return
      const remaining = state.pos ? Math.hypot(target.x - state.pos.x, target.z - state.pos.z) : Infinity
      if (remaining <= 8) waterMemoryTried.add(waterKey)
      else if (remaining >= before - 1) waterMemoryTried.add(legKey)
      continue
    }
    const direction = await waterSearchDirection()
    if (died || strategyInterrupted || direction === undefined) return
    const from = state.pos && { ...state.pos }
    const e = await act('explore', { block: 'water', waterSource: true, radius: 48, stepDistance: 80, direction,
      newView: process.env.ND_OW_KIT_WATER !== '0', timeoutSeconds: 150 })
    const foundAt = e.detail?.found ? e.detail.at : null
    const foundKey = foundAt && Number.isFinite(foundAt.x) && Number.isFinite(foundAt.z)
      ? `${Math.round(foundAt.x / 4)},${Math.round((foundAt.y ?? 64) / 4)},${Math.round(foundAt.z / 4)}` : null
    if (!foundAt || (foundKey && waterExploreTried.has(foundKey))) await walkAway(60, Math.PI / 4)
    // Источник виден дальше радиуса ведра (32) — explore отвечает «уже видно», ведро «не вижу»: подойти к нему.
    else if (state.pos && Math.hypot(foundAt.x - state.pos.x, foundAt.y - state.pos.y, foundAt.z - state.pos.z) > 6) {
      if (foundKey) waterExploreTried.add(foundKey)
      await act('goto', { x: foundAt.x, y: foundAt.y, z: foundAt.z, range: 4, timeoutSeconds: 60 })
    }
    if (process.env.ND_OW_KIT_WATER !== '0' && !e.detail?.found && from && state.pos &&
        Math.hypot(from.x - state.pos.x, from.y - state.pos.y, from.z - state.pos.z) < 1) {
      setWaterSearchFailedView(waterSearchView)
      log('вода: разведка и обход без пути — тот же вид не повторяю')
      return
    }
  }
})

let castRuns = 0

const waterMemoryTried = new Set<string>()
const waterExploreTried = new Set<string>()
const obsSearchMemo = { dir: 0, dryBudgets: 0, relocRot: 0 }

// Литьё без воды в ведре невозможно (портал из лавы и воды; «одно ведро: вода с собой»): этап cast без water_bucket падал сразу
// «нет воды в ведре», дважды — пауза, а вода сама в паузе (ocr0-fp1-s11-1-kit-941 16.10: 7-я–24-я мин без шага). ND_CAST_NEEDS_WATER=0 — прежнее.
defStage('cast', () => !known.portal && (process.env.ND_CAST_NEEDS_WATER === '0' || have('water_bucket') > 0), async () => {
  castRuns++
  let surfaceLooks = 0
  await sense()
  if (typeof leaveWardenAtLava === 'function' && !sit.surface && y() <= -40 && await leaveWardenAtLava()) return
  if (weakAndHungry()) { log(`хп ${Math.round(state.health ?? 0)} и еды нет — к лаве не иду, сначала охота`); return }
  if (OW_DEEP) {
    await readMemory()
    if (portalBuckets() === 2 && skyLavaSeen && NATURAL && naturalTried < 1) { if (await naturalCast()) { if (known.portal && typeof ensurePreNetherKit === 'function') await ensurePreNetherKit(); return } if (died) return }
    if (!known.lava && sit.surface) await act('observe', { radius: 64 })
    if (!deepLava && known.lava && !sit.surface && near3(known.lava, 48) && !deepBad.some(b => Math.hypot(b.x - known.lava.x, b.y - known.lava.y, b.z - known.lava.z) < 6)) setDeepLava(known.lava)
    if (deepLava || !surfaceLavaNear()) { await deepCast(); return }
  }
  if (await dayLavaStep()) return
  // W2-4b: после 2 пустых наземных/небесных обзоров лавы с готовым набором (в спидране / OW_DEEP) — сразу в deepCast.
  const skySeenNow = typeof skyLavaSeen !== 'undefined' ? skyLavaSeen : null
  const emptySurveysNow = typeof getEmptySurfaceLavaSurveys === 'function' ? getEmptySurfaceLavaSurveys() : 0
  if ((OW_DEEP || state.playPolicy?.mode === 'speedrun') && emptySurveysNow >= 2 && !known.portal && !known.lava && !skySeenNow &&
      typeof have === 'function' && have('water_bucket') > 0 && typeof lighter === 'function' && lighter() && typeof deepCast === 'function') {
    log(`литьё: ${emptySurveysNow} пустых обзоров лавы поверху при готовом наборе — перехожу к deepCast`)
    await deepCast()
    return
  }
  if (process.env.ND_OW_KIT_LAVA !== '0') await readMemory()
  // ND_OW_SKY_LAVA_FIRST=1: днём увиденное с вышки озеро под небом (проверенный источник) важнее неподтверждённой пещерной лавы, которой
  // перезаписалась память: owC12c-13 — озеро в 20 бл. от спавна с 0-й мин, ночью память сменила лава штрека y14 и y−54, днём 11 отказов
  // «не вижу лавы-источника» внизу до конца прогона. Спидраннер идёт к озеру, которое видел.
  // W11-1: if skyLavaSeen was already blacklisted into lavaBadSites, clear it so night/dawn logic never resurrects a dead pool!
  if (typeof skyLavaSeen !== 'undefined' && skyLavaSeen && Number.isFinite(skyLavaSeen.x) && Number.isFinite(skyLavaSeen.z) &&
      lavaBadSites.some(b => Math.hypot(b.x - skyLavaSeen.x, b.z - skyLavaSeen.z) < 24) && typeof setSkyLavaSeen === 'function') {
    setSkyLavaSeen(null)
  }
  const skyConfirmed = typeof skyLavaSeen !== 'undefined' && !!skyLavaSeen && !skyLavaSeen.hint && Number.isFinite(skyLavaSeen.x) &&
    !lavaBadSites.some(b => Math.hypot(b.x - skyLavaSeen.x, b.z - skyLavaSeen.z) < 24)
  // W19 (w18-l2-ow slot-3): если known.lava очищена, но в памяти есть подтверждённое озеро под небом — восстановить его сразу.
  if (dim() === 'overworld' && !sit.night && skyConfirmed && !known.lava) {
    log(`литьё: восстанавливаю запомненное озеро под небом ${skyLavaSeen.x},${skyLavaSeen.y},${skyLavaSeen.z}`)
    known.lava = { x: skyLavaSeen.x, y: skyLavaSeen.y, z: skyLavaSeen.z }
    setLavaSourceKnown(true)
  }
  if (process.env.ND_OW_SKY_LAVA_FIRST === '1' && dim() === 'overworld' && !sit.night && skyConfirmed && known.lava &&
      !lavaSourceKnown && (known.lava.x !== skyLavaSeen.x || known.lava.z !== skyLavaSeen.z)) {
    log(`литьё: пещерная лава ${known.lava.x},${known.lava.y},${known.lava.z} не подтверждена — к озеру под небом ${skyLavaSeen.x},${skyLavaSeen.y},${skyLavaSeen.z}`)
    known.lava = { x: skyLavaSeen.x, y: skyLavaSeen.y, z: skyLavaSeen.z }
    setLavaSourceKnown(true)
    if (!sit.surface) { await toSurface(); await sense(); if (died || strategyInterrupted) return }
  }
  if (!sit.surface && dim() === 'overworld' && !sit.night &&
      (process.env.ND_OW_KIT_LAVA === '0' || !known.lava)) await act('shelter', { mode: 'exit' })
  if (process.env.ND_OW_KIT_LAVA === '0') await readMemory()
  await skyLavaLook()
  // ND_OW_CAST_LOOK=1: литьё поверху, а проверенного источника нет (в памяти — пещерная лава штрека) — вышка обзора с этого места
  // (раз на клетку), а не только взгляд с земли: owN0-owC12-07 (−2642) — с y55 у оврага «лавы под небом не видно», озеро в 57 бл. за
  // рельефом, 8 мин литья у неподтверждённой пещерной лавы y15.
  // Пещерная лава в памяти глубоко под ногами (ниже на 16+) — тоже: с вершины горы виден лавовый пруд в 100 бл., а литьё шло в пещеру на
  // 106 бл. ниже (owN2-owC5-05, 5730: y112 над лавой y6, «не вижу лавы-источника в 24 блоках» до конца дня).
  const deepMemory = !!known.lava && (known.lava.y ?? 64) < y() - 16
  if (process.env.ND_OW_CAST_LOOK === '1' && (!lavaSourceKnown || deepMemory) && sit.surface && !died) {
    if (deepMemory) { setSkyLookAt(null); await skyLavaLook() }
    await lavaLookout(deepMemory); await refresh()
  }
  if (!known.lava) await act('observe', { radius: 48 })
  // W10-2 (Slot 4): already deep at Y<=-20 with diamond_pick + partial obsidian (>=4) + water + lighter —
  // finish right here via deepCast instead of climbing 100+ blocks up to chase a stale high-Y lava memory!
  if (!sit.surface && dim() === 'overworld' && state.pos && state.pos.y <= -20 &&
      known.lava && (known.lava.y ?? 64) >= state.pos.y + 16 &&
      (typeof PICK_DIAMOND !== 'undefined' ? have(PICK_DIAMOND) : have(/^(diamond|netherite)_pickaxe$/)) > 0 &&
      have('obsidian') >= 4 && have('water_bucket') > 0 && lighter() && typeof deepCast === 'function') {
    log(`литьё: уже глубоко (y ${Math.round(state.pos.y)}) с алмазной киркой и ${have('obsidian')}/10 обсидиана — лью на глубине вместо подъёма к старой лаве (y ${known.lava.y})`)
    known.lava = null
    setLavaSourceKnown(false)
    await deepCast()
    return
  }
  // W9-3 (Slot 1 +24m, 69 min saved!): if remembered lava is UP on the surface (y >= 50 and >= 16 blocks above us)
  // while we are underground, climb to the surface FIRST instead of tunneling at y=15, breaking all pickaxes,
  // and calling portal cast from 54 blocks below the lake!
  if (!sit.surface && dim() === 'overworld' && known.lava && state.pos &&
      (known.lava.y ?? 64) >= state.pos.y + 16 && (known.lava.y ?? 64) >= 50 && typeof toSurface === 'function') {
    log(`литьё: озеро поверху (${known.lava.x},${known.lava.y},${known.lava.z}), я под землёй (y ${Math.round(state.pos.y)}) — сначала наверх`)
    await toSurface()
    await sense()
    if (died || strategyInterrupted) return
    if (!sit.surface && state.pos && (known.lava.y ?? 64) >= state.pos.y + 16) return
  }
  // W22 (w21-l2-ow slot-2 +26..+30m): on the surface with full kit (water_bucket + lighter) and no sky lava,
  // do NOT spend 3–4 min trekking >48 bl. across surface terrain/water toward unconfirmed deep cave lava (y < y()-16);
  // descend straight to deep aquifer lava via deepCast() from here.
  const deepCaveMemory = !!known.lava && !lavaSourceKnown && (known.lava.y ?? 64) < y() - 16 &&
    !!state.pos && Math.hypot(known.lava.x - state.pos.x, known.lava.z - state.pos.z) > 48
  if (sit.surface && dim() === 'overworld' && deepCaveMemory &&
      (OW_DEEP || process.env.ND_OW_DEEP_LAVA === '1' || state.playPolicy?.mode === 'speedrun') &&
      typeof have === 'function' && have('water_bucket') > 0 && typeof lighter === 'function' && lighter() &&
      typeof deepCast === 'function') {
    log(`литьё: далёкая неподтверждённая пещерная лава (${known.lava.x},${known.lava.y},${known.lava.z}, ${Math.round(Math.hypot(known.lava.x - state.pos.x, known.lava.z - state.pos.z))} бл.) при готовом наборе — спускаюсь в deepCast отсюда`)
    known.lava = null
    setLavaSourceKnown(false)
    await deepCast()
    return
  }
  // W87/s12: the direct 3D goto dug from y65 toward y-55 through a flooded cave.
  // Cross the surface to the remembered pool, then let descend handle visible water and cave drops.
  if (state.pos && typeof known.lava?.y === 'number' && known.lava.y < y() - 16 &&
      sit.surface && state.playPolicy?.mode === 'speedrun' && typeof descend === 'function') {
    const target = known.lava
    if (Math.hypot(target.x - state.pos.x, target.z - state.pos.z) > 8) {
      if (!await goToward({ x: target.x, z: target.z }, 8) || died || strategyInterrupted) return
    }
    await descend(target.y + 2, { stopAtLava: true })
    if (died || strategyInterrupted) return
    await sense()
    if (descendLava) known.lava = { ...descendLava }
    else if (y() > target.y + 16) return
  }
  if (known.lava && state.pos && Math.hypot(known.lava.x - state.pos.x, known.lava.z - state.pos.z) > 16) {
    const distBefore = Math.hypot(known.lava.x - state.pos.x, known.lava.z - state.pos.z)
    // W159 + W163 (w158-l3-fullrun s4@+41m; w162-l3-fullrun s2@100..147m: at y=-2/-18 underground, known.lava
    // at y=-55 missed y()<=-30 -> ran 12x 120s 2D goToward timeouts -> WATCHDOG:food):
    // whenever underground (!sit.surface) and known.lava is deep (y <= -30):
    // within <= 32 bl. horizontally AND <= 12 bl. vertically try one 3D goto; otherwise (or if not reached),
    // drop the occluded deep cave lava marker and run deepCast() cleanly to y=-54!
    const deepUndergroundLava = !sit.surface && typeof known.lava.y === 'number' && known.lava.y <= -30
    if (deepUndergroundLava) {
      const dyDeep = Math.abs((known.lava.y ?? y()) - y())
      if (distBefore <= 32 && dyDeep <= 12) {
        await act('goto', { x: known.lava.x, y: known.lava.y + 1, z: known.lava.z, range: 4, surface: false, descent: false, timeoutSeconds: 45 })
        if (died || strategyInterrupted) return
        await sense()
      }
      const deepReached = !!known.lava && !!state.pos &&
        Math.hypot(known.lava.x - state.pos.x, known.lava.z - state.pos.z) <= 12 &&
        Math.abs((known.lava.y ?? y()) - y()) <= 8
      if (!deepReached && (OW_DEEP || state.playPolicy?.mode === 'speedrun') &&
          have('water_bucket') > 0 && lighter() && typeof deepCast === 'function') {
        log(`литьё у дна: далёкая пещерная лава (${Math.round(distBefore)} бл. на y=${known.lava?.y}, я на y=${Math.round(y())}) не достигнута по уровню — забываю метку и продолжаю deepCast на месте`)
        known.lava = null
        setLavaSourceKnown(false)
        await deepCast()
        return
      }
    } else {
      await goToward(known.lava, 8)
      // W19 (w18-l2-ow slot-3) + W163 (underground stalled goToward -> deepCast instead of spinning):
      // если озеро заблокировано рельефом/водой и подход почти не сдвинул нас при готовом наборе — сразу в deepCast!
      const distAfter = known.lava && state.pos ? Math.hypot(known.lava.x - state.pos.x, known.lava.z - state.pos.z) : 0
      const farBlocked = distBefore >= 120 && distAfter > 110 && (distBefore - distAfter) < 45
      const undergroundStalled = !sit.surface && distAfter >= distBefore - 2
      if (!died && !strategyInterrupted && (farBlocked || undergroundStalled) &&
          (OW_DEEP || state.playPolicy?.mode === 'speedrun') && have('water_bucket') > 0 && lighter() && typeof deepCast === 'function') {
        log(`литьё: озеро (${Math.round(distBefore)} → ${Math.round(distAfter)} бл.) тяжело досягаемо при готовом наборе — перехожу к deepCast`)
        if (undergroundStalled) { known.lava = null; setLavaSourceKnown(false) }
        await deepCast()
        return
      }
    }
  }
  // W11-1: only detour for nearby structure chests before casting if we still lack lighter or gold armor;
  // when water + lighter + gold are already in hand (Slot 3 +8m/+43m), don't wander 52-63s away from the lava lake!
  const readyForNetherCast = typeof have === 'function' && have('water_bucket') > 0 &&
    typeof lighter === 'function' && !!lighter() &&
    typeof goldOn === 'function' && !!goldOn()
  if (!readyForNetherCast) await lootSeenStructures(32)
  const hasLighter = await ensureFlint()
  if (died || strategyInterrupted) return
  if (hasLighter === false && typeof lighter === 'function' && !lighter()) {
    log('литьё: огнива нет после поиска кремня — озеро лавы не трачу без поджига')
    return
  }
  // W11-1: if structure looting or flint search walked us away from known.lava (>12 bl.), return to the lava shore before casting.
  const deepLavaBlockedY = !sit.surface && known.lava && typeof known.lava.y === 'number' && known.lava.y <= -30 && Math.abs(known.lava.y - y()) > 12
  if (known.lava && !deepLavaBlockedY && state.pos && Math.hypot(known.lava.x - state.pos.x, known.lava.z - state.pos.z) > 12 && typeof goToward === 'function') {
    await goToward(known.lava, 8)
    if (died || strategyInterrupted) return
  }
  const dropBadLava = bad => {
    if (!bad) return
    lavaBadSites.push({ ...bad })
    if (typeof deepBad !== 'undefined' && Array.isArray(deepBad)) deepBad.push({ ...bad })
    if (typeof skyLavaSeen !== 'undefined' && skyLavaSeen && Number.isFinite(skyLavaSeen.x) && Number.isFinite(skyLavaSeen.z) &&
        Math.hypot(skyLavaSeen.x - bad.x, skyLavaSeen.z - bad.z) < 24 && typeof setSkyLavaSeen === 'function') {
      setSkyLavaSeen(null)
    }
    known.lava = null; setLavaSourceKnown(false); setSkyLookAt(null)
  }
  let surfaceShoreRetry = false
  for (let i = 0; i < 6 && !known.portal; i++) {
    await recoverGuard()
    if (died) return
    await sense()
    if (state.playPolicy?.mode !== 'speedrun' && sit.night && sit.surface && dim() === 'overworld') { await nightGuard(); continue }
    await unclutter()
    // W77 (w76-l3-fullrun slot-1@25.3m: walked into y=-57 lava during portal-kit explore(surface:false) after goto
    // stopped 7 bl. behind a deepslate wall): at deep aquifer level (y <= -40), approach remembered lava via safe
    // controlled tunnel (built-in lava-edge stop) BEFORE castForKit; if lava is still occluded, avoid explore(surface:false)!
    if (!sit.surface && y() <= -40 && known.lava && state.pos && have(/_pickaxe$/) > 0) {
      const ldx = known.lava.x - state.pos.x
      const ldz = known.lava.z - state.pos.z
      const lHoriz = Math.hypot(ldx, ldz)
      if (lHoriz > 4 && lHoriz <= 24) {
        const tDir = Math.abs(ldx) >= Math.abs(ldz) ? (ldx > 0 ? 'east' : 'west') : (ldz > 0 ? 'south' : 'north')
        log(`литьё у дна: подхожу к известной лаве (${known.lava.x},${known.lava.y},${known.lava.z}) безопасным штреком (${tDir}) вместо explore`)
        const tr = await act('tunnel', { direction: tDir, length: Math.min(12, Math.max(2, Math.floor(lHoriz) - 2)), torchEvery: 0, timeoutSeconds: 60 })
        if (died || strategyInterrupted) return
        const tWhy = String((tr?.detail && tr.detail.stopped) || '')
        if (!/лава на/.test(tWhy)) {
          const obs = await act('observe', { radius: 16 })
          if (died || strategyInterrupted) return
          const seesLava = Array.isArray(obs?.detail?.blocks) && obs.detail.blocks.some(b => b && b.name === 'lava')
          if (!seesLava) {
            log('литьё у дна: лава в памяти скрыта за породой — сбрасываю метку и иду штреком (без explore в лаву)')
            known.lava = null
            setLavaSourceKnown(false)
            await act('tunnel', { direction: ['north', 'east', 'south', 'west'][(i + 1) % 4], length: 16, torchEvery: have('torch') ? 8 : 0, timeoutSeconds: 120 })
            continue
          }
        }
      }
    }
    // W25 (w24-l3-fullrun slot-4): underground cast at y=-54 needs windows:true to carve a solid bank
    // instead of failing "берег не твёрдый (107)" 20x in a row.
    // W167 (w166 s1@22m): after a surface "места на берегу нет" refusal, also enable windows/maxDig:64
    // so shoreline grass/hills can be cleared instead of rejecting the lake!
    const r = await castForKit({
      mode: 'cast',
      ...(!sit.surface || surfaceShoreRetry ? { windows: true, maxDig: 64, keep: 8, radius: 12 } : {}),
      timeoutSeconds: 540
    })
    await readMemory()
    if (known.portal && !died) { if (typeof ensurePreNetherKit === 'function') await ensurePreNetherKit(); break }
    if (died || strategyInterrupted) break
    // W189 (w188-l3 s2@31.9m lava death on 2nd portal(cast) right after TACTICAL "лава не застыла"):
    // NEVER immediately loop into a 2nd portal(cast) after a TACTICAL interrupt — sense, escape_fire if hot, and exit!
    if (r.status === 'interrupted' || r.code === 'TACTICAL') {
      await sense()
      if ((sit.inLava || sit.onFire) && !died) await act('escape_fire')
      break
    }
    if (process.env.ND_OW_KIT_FRAME !== '0' && r.detail?.retryBlocked) {
      if (known.lava) {
        log(`литьё: источники у ${known.lava.x},${known.lava.y},${known.lava.z} не изменились — забываю озеро`)
        dropBadLava(known.lava)
      } else {
        log('литьё: источники у сохранённой рамы не изменились — новая точка обзора вместо того же повтора')
      }
      if (!sit.surface && y() <= -40 && have(/_pickaxe$/) > 0) {
        await act('tunnel', { direction: ['north', 'east', 'south', 'west'][i % 4], length: 12, torchEvery: have('torch') ? 8 : 0, timeoutSeconds: 90 })
      } else {
        await act('explore', { block: 'lava', newView: true, radius: 48, stepDistance: 16, surface: !!sit.surface, timeoutSeconds: 60 })
      }
      break
    }
    const why = String((r.detail && r.detail.stopped) || r.error || '')
    // W21 (w20-l2-ow slot-1): CAST_UNSAFE: magma_block у руин портала — не моб, а магма под ногами/рядом; отойти на 6 бл. вбок!
    if (/CAST_UNSAFE:.*magma_block/i.test(why) && !died) {
      log('литьё: рядом magma_block — отхожу в сторону для безопасного берега')
      await walkAway(6, Math.PI / 2, y())
      continue
    }
    // W159 (w158-l3-fullrun s1@+21..22m: CAST_UNSAFE: iron_golem 3x at village ruined portal -> 22 min lost):
    // neutral iron_golem / polar_bear / enderman is NOT in sit.foes, so answerThreat does nothing!
    // Step around to the opposite shore once; if still blocked at this lake, blacklist site and pivot to deepCast.
    if (/CAST_UNSAFE:.*(iron_golem|polar_bear|enderman)/i.test(why) && (sit.foes ?? 0) === 0 && !died) {
      const nKey = known.lava ? `neutral:${Math.round(known.lava.x / 8)},${Math.round(known.lava.z / 8)}` : 'neutral:here'
      const nFails = (castSiteFails.get(nKey) || 0) + 1
      castSiteFails.set(nKey, nFails)
      if (nFails < 2) {
        log(`литьё: нейтральный моб у озера (${why.slice(0, 60)}) — обхожу с другой стороны берега`)
        await walkAway(10, Math.PI / 2, y())
        continue
      }
      log(`литьё: нейтральный моб мешает у озера (${nFails}×) — бросаю это место`)
      if (known.lava) dropBadLava(known.lava)
      if ((OW_DEEP || state.playPolicy?.mode === 'speedrun') && have('water_bucket') > 0 &&
          typeof lighter === 'function' && lighter() && typeof deepCast === 'function') {
        await deepCast()
        return
      }
      break
    }
    // W3-3b: пересохшее озеро («лава кончилась») немедленно заносится в чёрный список и очищается из known.lava,
    // чтобы не крутить десятки повторных поисков/слухов у пустой лужи (слот 3).
    if (known.lava && /лава кончилась/.test(why)) {
      log(`литьё: лава у ${known.lava.x},${known.lava.y},${known.lava.z} кончилась — забываю это озеро`)
      dropBadLava(known.lava)
      if ((OW_DEEP || state.playPolicy?.mode === 'speedrun') && typeof have === 'function' && have('water_bucket') > 0 &&
          typeof lighter === 'function' && lighter() && typeof deepCast === 'function') {
        log('литьё: озеро исчерпано при готовом наборе — перехожу к deepCast')
        await deepCast()
        return
      }
      break
    }
    // Литьё у этого озера не встаёт (лава под навесом, берег из жидкости — cl-ai 14.10; подпорка/грань — W3-3a слот 4):
    // после отказов место плохое, ищем другое озеро.
    // Тот же отказ с той же точки (тело не сдвинулось на 3 бл. с прошлого отказа у этой лавы) — причина не изменилась: место плохое
    // сразу; издалека тоже считается (ocr/m2g/rgk 16.10: 278 отказов «не вижу лавы-источника» на 75 сцен, литьё до конца 25 мин).
    const castSame = process.env.ND_CAST_SAME_FAIL === '1'
    const castProgress = Array.isArray(r.detail?.cast) ? r.detail.cast.length : 0
    // W26 (w25-l3-fullrun slot-4@99m..101m): unmineable ore in top frame clearance (deepslate_redstone_ore with only stone_pickaxe)
    // looped 35x in a row on the exact same saved frame; immediately blacklist this lava site and pivot to deepCast for clean lava.
    const unmineableFrame = castProgress === 0 && /нужна кирка получше|расчистка верха:.*кирк/i.test(why) &&
      !have(/^(iron|diamond|netherite)_pickaxe$/)
    if (unmineableFrame) {
      const badSite = known.lava || r.detail?.site?.origin || (state.pos ? { x: Math.floor(state.pos.x), y: Math.floor(state.pos.y), z: Math.floor(state.pos.z) } : null)
      log(`литьё: в расчистке рамы руда не по кирке (${why.slice(0, 100)}) — бросаю это место`)
      dropBadLava(badSite)
      if ((OW_DEEP || state.playPolicy?.mode === 'speedrun') && typeof have === 'function' && have('water_bucket') > 0 &&
          typeof lighter === 'function' && lighter() && typeof deepCast === 'function') {
        log('литьё: рама упёрлась в руду не по кирке — перехожу к deepCast за чистым берегом')
        await deepCast()
        return
      }
      break
    }
    const badCastReason = /не вижу лавы|места на берегу нет|места под раму/.test(why) ||
      (castProgress === 0 && /подпорка|грань постановки не видна|расчистить место|не встал на|перемычка|луч к грани/.test(why))
    // W20 (w19-l2-ow slot-4): маленькая лужа <10 источников («всего 4 (10)») физически не может отлить портал;
    // недостижимая пещерная лава (y<40 под землёй) с 2 отказами «не вижу лавы-источника» бросается сразу в deepCast.
    const tinyMatch = castProgress === 0 ? /места на берегу нет:.*всего\s+(\d+)\s*\(10\)/.exec(why) : null
    const tinyPool = !!(tinyMatch && Number(tinyMatch[1]) < 10)
    const caveMissingLava = process.env.ND_OW_KIT_FRAME !== '0' && !sit.surface && !!known.lava && (known.lava.y ?? 64) < 40 &&
      castProgress === 0 && /не вижу лавы-источника/.test(why)
    if (known.lava && state.pos && badCastReason &&
        (castSame || tinyPool || caveMissingLava || Math.hypot(known.lava.x - state.pos.x, (known.lava.y ?? state.pos.y) - state.pos.y, known.lava.z - state.pos.z) <= 12)) {
      const key = `${Math.round(known.lava.x / 8)},${Math.round(known.lava.z / 8)}`
      const lastAt = castSame ? castSiteFailAt.get(key) : null
      const samePlace = castSame && lastAt && Math.hypot(lastAt.x - state.pos.x, lastAt.y - state.pos.y, lastAt.z - state.pos.z) < 3
      if (castSame) castSiteFailAt.set(key, { ...state.pos })
      castSiteFails.set(key, (castSiteFails.get(key) || 0) + 1)
      const dryMissingLava = process.env.ND_OW_KIT_FRAME !== '0' && castProgress === 0 && /не вижу лавы-источника/.test(why) &&
        Math.hypot(known.lava.x - state.pos.x, (known.lava.y ?? state.pos.y) - state.pos.y, known.lava.z - state.pos.z) <= 12
      const fastShoreDrop = process.env.ND_OW_KIT_FRAME !== '0' && OW_DEEP && castProgress === 0 && /места на берегу нет|места под раму/.test(why)
      const failLimit = tinyPool ? 1 : (dryMissingLava || fastShoreDrop || caveMissingLava) ? 2 : 4
      if (samePlace || castSiteFails.get(key) >= failLimit) {
        log(`литьё: у лавы ${known.lava.x},${known.lava.y},${known.lava.z} рама не встаёт (${castSiteFails.get(key)} отказа) — ищу другое озеро`)
        dropBadLava(known.lava)
        // W63 (w62-l3-fullrun slot-1@19m -> 63 min lost!): on daytime surface in speedrun mode (!OW_DEEP),
        // rejecting a tiny ruined-portal puddle before any surface lava search must NOT dive straight to y=-54;
        // try daytime surface lava search first! (Underground tinyPool / OW_DEEP fastShoreDrop still pivot immediately.)
        const surfaceTinyBeforeSearch = sit.surface && !sit.night && !OW_DEEP && tinyPool && surfaceLooks === 0
        if (!surfaceTinyBeforeSearch && (fastShoreDrop || tinyPool || caveMissingLava) && (OW_DEEP || state.playPolicy?.mode === 'speedrun') &&
            have('water_bucket') > 0 && typeof lighter === 'function' && lighter() && typeof deepCast === 'function') {
          log('литьё: пещерная/малая лужа не годится при готовом наборе — сразу к deepCast')
          await deepCast()
          return
        }
        if (surfaceTinyBeforeSearch) {
          log('литьё: малая лужа поверху днём — сначала ищу поверхностное озеро перед deepCast')
          continue
        }
        // W178 (w177-l3 s1@25m->47m: after 4 fails on tiny surface ruin puddle (21,63,10), break exited cast
        // without running lavaLookout(), wasting 21 min diving to y=-54 and climbing back up where lookout
        // immediately found surface lake (-71,63,15) and cast in 60s!): scan surface horizon before giving up!
        if (sit.surface && !sit.night && !OW_DEEP && !died && !strategyInterrupted &&
            typeof skyLavaLook === 'function') {
          if (await skyLavaLook()) continue
          if (!known.lava && !died && !strategyInterrupted && typeof lavaLookout === 'function') {
            await lavaLookout()
            if (typeof refresh === 'function') await refresh()
            if (known.lava) continue
          }
        }
        break
      }
    }
    const needWhat = String((r.detail && r.detail.need && r.detail.need.what) || '')
    if (/cobblestone|stone/.test(needWhat)) {
      const filler = /^(cobblestone|cobbled_deepslate|dirt|stone|deepslate|andesite|diorite|granite|tuff|netherrack|blackstone|basalt|sandstone|red_sandstone)$/
      const want = Number(r.detail.need.count) || 3
      const before = have(filler)
      await act('mine', { block: 'dirt,grass_block,stone,deepslate,andesite,diorite,granite,tuff,sandstone,red_sandstone', count: Math.max(1, want - have(filler)), radius: 32, dry: true, timeoutSeconds: 35 })
      if (have(filler) < want) await act('dig_down', { mode: 'stairs', depth: 8, torchEvery: 0, maxFallHp: 0, timeoutSeconds: 90 })
      if (have(filler) <= before) break
      continue
    }
    if (r.detail && r.detail.need) break
    if (/не вижу лавы/.test(why)) {
      if (process.env.ND_OW_KIT_LAVA !== '0' && known.lava) {
        const before = state.pos && { ...state.pos }
        await approachCastLava()
        if (died || strategyInterrupted) return
        if (before && state.pos && ['x', 'y', 'z'].some(axis => Math.floor(state.pos[axis]) !== Math.floor(before[axis]))) continue
      } else if (known.lava && state.pos && i < 3) {
        const before = { ...state.pos }
        const dx = known.lava.x - before.x
        const dz = known.lava.z - before.z
        const lower = typeof known.lava.y === 'number' && known.lava.y < before.y - 3
        if (lower && Math.hypot(dx, dz) <= 16) {
          const direction = Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? 'east' : 'west') : (dz > 0 ? 'south' : 'north')
          await act('dig_down', { mode: 'stairs', depth: Math.min(12, before.y - known.lava.y - 3), direction, timeoutSeconds: 90, maxFallHp: 0, torchEvery: 0 })
          await act('observe', { radius: 32 })
        } else if (Math.hypot(dx, (known.lava.y ?? y()) - before.y, dz) > 12) await goToward(known.lava, 8)
        // Рядом, но источника не видно (лава выше ног, за краем — cl-i 14.10: в 4.5 бл. «не вижу лавы-источника» и уход):
        // встать у самой лавы на её высоте.
        else await act('goto', { x: known.lava.x, y: known.lava.y, z: known.lava.z, range: 2, timeoutSeconds: 60 })
        if (died) return
        if (['x', 'y', 'z'].some(axis => Math.floor(state.pos[axis]) !== Math.floor(before[axis]))) continue
      }
      if (y() < 0) {
        await spares(120)
        await act('tunnel', { direction: ['north', 'east', 'south', 'west'][i % 4], length: 32, torchEvery: have('torch') ? 8 : 0, timeoutSeconds: 300 })
        if (!known.lava) await act('observe', { radius: 32 })
        continue
      }
      if (await skyLavaLook()) continue
      if (await lavaAtSeenRuins()) continue
      const e = await act('explore', { block: 'lava', lavaSource: true, radius: 48, stepDistance: 60, timeoutSeconds: 150, surface: true })
      if (e.detail && e.detail.found) continue
      const emptySurveys = typeof recordEmptySurfaceLavaSurvey === 'function' ? recordEmptySurfaceLavaSurvey(state.pos) : 0
      const canFastDeepCast = (OW_DEEP || state.playPolicy?.mode === 'speedrun') && have('water_bucket') > 0 && lighter() && typeof deepCast === 'function'
      ++surfaceLooks
      if (!known.lava && canFastDeepCast && surfaceLooks >= 1) {
        log(`литьё: поверху лавы нет (${Math.max(surfaceLooks, emptySurveys)} обзор) и набор готов — сразу к deepCast`)
        await deepCast()
        return
      }
      if (surfaceLooks >= 2 && !known.lava) {
        setCastSurfaceFailed(true)
        log('литьё: поверху лавы нет (обзор и две разведки) — запасной путь: железная кирка, алмазы, обсидиан ведром у лавы глубоко')
        return
      }
      continue
    }
    if (/места под раму|места на берегу нет/.test(why)) {
      surfaceShoreRetry = true
      // W167 (w166 s1@22m): standing 7-10 bl. back from a surface lava pool occluded half the sources behind
      // the grass rim ("лавы 6"); step up to range 3 of known.lava on the first shore miss instead of walking 12 bl. away!
      const lavaDist = known.lava && state.pos ? Math.hypot(known.lava.x - state.pos.x, known.lava.z - state.pos.z) : 0
      if (i === 0 && sit.surface && known.lava && lavaDist > 3.5 && lavaDist <= 16 && typeof act === 'function') {
        log(`литьё: подхожу ближе к кромке лавы ${known.lava.x},${known.lava.y},${known.lava.z} для обзора всех источников`)
        await act('goto', { x: known.lava.x, y: known.lava.y, z: known.lava.z, range: 3, surface: true, timeoutSeconds: 30 })
      } else {
        await walkAway(12, Math.PI / 2, y())
      }
      continue
    }
    if (castProgress === 0 && /не встал на/.test(why)) {
      // W9-3 (Slot 3 +44m) + W77 (w76-l3-fullrun slot-1@25.3m): underground at y<=-40, NEVER run explore(surface:false)
      // next to aquifer lava lakes — shift safely via a 6-bl. lateral tunnel instead!
      if (!sit.surface && y() <= -40 && have(/_pickaxe$/) > 0) {
        await act('tunnel', { direction: ['east', 'south', 'west', 'north'][i % 4], length: 6, torchEvery: 0, timeoutSeconds: 45 })
      } else if (!sit.surface) {
        await act('explore', { block: 'lava', lavaSource: true, newView: true, radius: 24, stepDistance: 8, surface: false, timeoutSeconds: 30 })
      } else {
        await walkAway(12, Math.PI / 2, y())
      }
      continue
    }
  }
})

defStage('diamond', () => !have(PICK_DIAMOND) && !known.portal, async () => {
  if (y() > -55) await descend(-57)
  if (died) return
  await lightUp()
  const dirs = ['north', 'east', 'south', 'west']
  for (let i = 0; i < 14 && have('diamond') < 3; i++) {
    await recoverGuard()
    if (died) return
    await unclutter()
    await spares()
    const t = await act('tunnel', { direction: dirs[i % 4], length: 40, torchEvery: have('torch') ? 8 : 0, timeoutSeconds: 360 })
    await mineSeenAll('deepslate_diamond_ore,diamond_ore', 48)
    if (!known.lava && !known.portal) await act('observe', { radius: 32 })
    await act('mine', { block: 'deepslate_diamond_ore,diamond_ore', count: 6, radius: 32, timeoutSeconds: 180 })
    if (have('raw_iron') + have('iron_ingot') < 8) await mineSeenAll('deepslate_iron_ore,iron_ore', 24)
    await torches()
    if (t.detail && t.detail.need) {
      const needPickTable = t.detail.need.what === 'кирка' && !have('crafting_table') && have(/_planks$/) + 4 * have(LOGS) < 4
      if (needPickTable && !nightHold() && !died) {
        await act('mine', { block: 'crafting_table', count: 1, radius: 12, dry: true, timeoutSeconds: 20 })
        if (typeof refresh === 'function') await refresh()
        if (!have('crafting_table') && !died && await toSurface()) { await nightGuard(); await lumber(10); await spares(300) }
      }
      break
    }
  }
  if (have('diamond') >= 3) {
    await sticks(2)
    await craft('diamond_pickaxe')
  }
})

defStage('obsidian', () => have('obsidian') < 10 && !known.portal, async () => {
  // W27 (w26-l3-fullrun slot-3@59m): never stop to smelt raw_gold/iron in an open dark cave at y=-54
  // (especially when bucket lava didn't even fill a lava_bucket!) — only smelt if safe/sealed AND lava_bucket was scooped.
  if (have(/^raw_(iron|gold)$/) >= 3 && have(/^bucket$/) >= 1) {
    if (typeof sense === 'function') await sense()
    const safeSmelt = !(sit.foes > 0) && (y() > -40 || !!(sit.work && sit.work.sealed === true))
    if (!died && !strategyInterrupted && safeSmelt) {
      await act('bucket', { fluid: 'lava', radius: 24 })
      if (!died && !strategyInterrupted && have('lava_bucket') > 0) {
        await smeltAll('raw_iron', 'iron_ingot')
        await smeltAll('raw_gold', 'gold_ingot')
        await spendIron()
      }
    }
  }
  // W10-2 & W27 (w26-l3-fullrun slot-4@146m): retry descent to aquifer depth (y=-54) up to 3x with lateral bypass
  // if blocked by cave/water, and NEVER spin 10x obsidian + dry tunnels at y=-2 where no aquifer lava exists!
  for (let dTry = 0; dTry < 3 && y() > -48 && (!known.lava || Math.abs((known.lava.y ?? -54) - y()) > 12) && typeof descend === 'function' && !died && !strategyInterrupted; dTry++) {
    const yBefore = y()
    await descend(-54, { stopAtLava: true })
    if (died || strategyInterrupted) return
    if (y() <= -48 || (known.lava && Math.abs((known.lava.y ?? -54) - y()) <= 12)) break
    if (yBefore - y() < 2) {
      await act('tunnel', { direction: ['east', 'south', 'west'][dTry % 3], length: 8, torchEvery: have('torch') ? 8 : 0, timeoutSeconds: 90 })
      if (died || strategyInterrupted) return
    }
  }
  if (y() > -42 && (!known.lava || Math.abs((known.lava.y ?? -54) - y()) > 12)) {
    log(`обсидиан: спуск к лаве −54 встал на y ${Math.round(y())} — сухие штреки наверху не кручу`)
    return
  }
  const dirs = ['north', 'east', 'south', 'west']
  const OPP = { north: 'south', south: 'north', east: 'west', west: 'east' }
  const obsMemo = typeof obsSearchMemo !== 'undefined' ? obsSearchMemo : { dir: 0, dryBudgets: 0, relocRot: 0 }
  let obsDir = Number(obsMemo.dir || 0) % 4
  let straightRun = 0
  let hearOff = 0
  let lastHeardDir = null
  let castTriedHere = false
  let sawLavaOrObs = false
  let obsDriftMoved = 0
  let obsDryLegs = 0
  const steppedUpAt = new Set()
  for (let i = 0; i < 10 && have('obsidian') < 10 && !known.portal; i++) {
    await recoverGuard()
    if (died || strategyInterrupted) return
    const beforeObs = have('obsidian')
    const r = await act('obsidian', { count: 10 - beforeObs, radius: 24, timeoutSeconds: 300 })
    if (have('obsidian') >= 10 || known.portal) { obsMemo.dryBudgets = 0; break }
    if (have('obsidian') > beforeObs) { castTriedHere = false; straightRun = 0; sawLavaOrObs = true; obsMemo.dryBudgets = 0 }
    const why = String((r.detail && r.detail.stopped) || r.error || '')
    if (/лава есть|не смог вылить воду/.test(why)) sawLavaOrObs = true
    if (r.detail && r.detail.need && r.detail.need.what === 'water_bucket') break
    if (r.detail && r.detail.need && /pickaxe/.test(r.detail.need.what)) break
    // W10-2: when lava IS visible right here but obsidian couldn't pour water / find a flat bank (Slot 4 lines 802/805/817),
    // try casting right here with windows (either completes the portal directly or creates obsidian blocks to mine!).
    if (!castTriedHere && /лава есть|не смог вылить воду/.test(why) && have('water_bucket') > 0 && lighter() && typeof castForKit === 'function') {
      castTriedHere = true
      await castForKit({ mode: 'cast', windows: true, maxDig: 64, keep: 8, radius: 12, timeoutSeconds: 180 })
      await readMemory()
      if (known.portal && !died) { obsMemo.dryBudgets = 0; if (typeof ensurePreNetherKit === 'function') await ensurePreNetherKit(); return }
      if (died || strategyInterrupted) return
      if (have('obsidian') >= 10) { obsMemo.dryBudgets = 0; break }
    }
    if (/лав/.test(why) || /не вижу/.test(why) || /не смог вылить воду/.test(why) || !(r.detail && r.detail.got)) {
      await unclutter()
      // W10-2: use honest lava sound (listen:16) at aquifer depth to head straight toward lava instead of blind squares.
      if (OW_HEAR && hearOff <= 0 && y() <= -40) {
        const h = await act('portal', { mode: 'cast', listen: 16, timeoutSeconds: 20 })
        if (died || strategyInterrupted) return
        const heard = h.detail?.heard?.[0] ?? null
        if (heard && dirs.includes(heard.dir)) {
          sawLavaOrObs = true
          if (lastHeardDir && OPP[lastHeardDir] === heard.dir) {
            hearOff = 3
            lastHeardDir = null
          } else {
            obsDir = dirs.indexOf(heard.dir)
            lastHeardDir = heard.dir
            straightRun = 0
          }
        } else {
          lastHeardDir = null
        }
      } else if (hearOff > 0) {
        hearOff--
      }
      const posBefore = state.pos && { ...state.pos }
      const t = await act('tunnel', { direction: dirs[obsDir], length: 24, torchEvery: have('torch') ? 8 : 0, timeoutSeconds: 180 })
      if (died || strategyInterrupted) return
      const tWhy = String((t.detail && t.detail.stopped) || t.error || '')
      if (/лава/.test(tWhy)) sawLavaOrObs = true
      // W27 (w26-l3-fullrun slot-4@124m): tunnel at y=-54 stopped 1 block short of y=-55 aquifer lava ("в 1 впереди снизу")
      // 6x in a row! Step up 1 block to y=-53 and probe 4 blocks forward to expose the lava cavern to honest LOS.
      if (/лава (?:у|на) .*снизу/.test(tWhy) && y() <= -53.5 && state.pos) {
        const stepKey = `${Math.floor(state.pos.x)},${Math.floor(state.pos.z)}:${dirs[obsDir]}`
        if (!steppedUpAt.has(stepKey)) {
          steppedUpAt.add(stepKey)
          await act('tunnel', { direction: 'up', length: 1, timeoutSeconds: 20 })
          if (died || strategyInterrupted) return
          await act('tunnel', { direction: dirs[obsDir], length: 4, torchEvery: have('torch') ? 8 : 0, timeoutSeconds: 45 })
          if (died || strategyInterrupted) return
          castTriedHere = false
          continue
        }
      }
      const posAfter = state.pos
      const moved = posBefore && posAfter ? Math.hypot(posAfter.x - posBefore.x, posAfter.z - posBefore.z) : 0
      const walkedEmptyOld = t.detail && t.detail.dug === 0 && (t.detail.walked ?? 0) > 0
      // W10-2 & W27 & W200: cap straight blind drift at 48 bl. and track dry legs for surface sector relocation.
      if (moved >= 1 && !walkedEmptyOld && !t.detail?.stopped) { straightRun += moved; obsDriftMoved += moved }
      else straightRun = 0
      if (!sawLavaOrObs && moved >= 8) obsDryLegs++
      if (moved < 1 || walkedEmptyOld || !!t.detail?.stopped || straightRun >= 48) {
        obsDir = (obsDir + 1) % 4
        straightRun = 0
        if (moved < 1 || walkedEmptyOld || !!t.detail?.stopped) { hearOff = Math.max(hearOff, 2); lastHeardDir = null }
      }
      obsMemo.dir = obsDir
      castTriedHere = false
      // W200 (w199-l3/s2@142..150m stuck on y=-54 in stageObsidian): after 5 dry legs (>=72 bl.) with 0 lava/sound/obsidian,
      // stop drilling the barren slate aquifer, climb all the way to surface (y>=58) and relocate 64 bl. horizontally!
      if (!sawLavaOrObs && obsDryLegs >= 5 && obsDriftMoved >= 72 && y() <= -40) break
    }
  }
  if (!died && !strategyInterrupted && !known.portal && have('obsidian') < 10 && !sawLavaOrObs &&
      obsDriftMoved >= 24 && y() <= -40) {
    const dryCount = (Number(obsMemo.dryBudgets) || 0) + 1
    obsMemo.dryBudgets = dryCount
    if (dryCount >= 2 || obsDryLegs >= 5) {
      obsMemo.dryBudgets = 0
      log('обсидиан: сухие проходы на глубине без лавы — поднимаюсь наверх и смещаюсь на 64 бл. для смены сектора')
      for (let upLeg = 0; upLeg < 3 && !died && !strategyInterrupted && y() < 58; upLeg++) {
        const yBeforeUp = y()
        const sr = await act('surface', { targetY: 64, timeoutSeconds: 120, preferPillar: true })
        if (!sr || sr.status === 'interrupted' || sr.code === 'TACTICAL' || died || strategyInterrupted) break
        if (y() - yBeforeUp < 2) break
      }
      if (!died && !strategyInterrupted && state.pos && y() >= 54) {
        const relocRot = Number(obsMemo.relocRot) || 0
        obsMemo.relocRot = relocRot + 1
        const offsets = [[64, 0], [0, 64], [-64, 0], [0, -64]]
        const [rx, rz] = offsets[relocRot % 4]
        await act('goto', { x: Math.round(state.pos.x + rx), z: Math.round(state.pos.z + rz), range: 4, surface: 'strict', timeoutSeconds: 45 })
      }
    }
  } else if (sawLavaOrObs) {
    obsMemo.dryBudgets = 0
  }
})

defStage('portal', () => !known.portal, async () => {
  if (have('obsidian') < 10) throw new Error(`обсидиана ${have('obsidian')} из 10`)
  if (!have('flint_and_steel') && !have('fire_charge')) {
    for (let i = 0; i < 4 && !have('flint'); i++) {
      const g = await act('mine', { block: 'gravel', dry: true, count: 6, radius: 32, timeoutSeconds: 150 })
      if (!(g.detail && g.detail.dug)) break
    }
    if (have('flint') && have('iron_ingot')) await craft('flint_and_steel')
  }
  // W10-2: if already deep underground (y <= -20) with 10 obsidian AND a lighter, build and light the portal right here
  // instead of climbing 118 blocks to the surface! Fall back to surface only if underground build fails.
  if (y() <= -20 && (have('flint_and_steel') || have('fire_charge'))) {
    const rDeep = await act('portal', { mode: 'build', timeoutSeconds: 180 })
    if (rDeep.detail && rDeep.detail.lit) {
      await readMemory()
      if (known.portal && !died && typeof ensurePreNetherKit === 'function') await ensurePreNetherKit()
      return
    }
    if (died || strategyInterrupted) return
  }
  await toSurface()
  await nightGuard()
  if (!have('flint_and_steel') && !have('fire_charge')) {
    for (let i = 0; i < 4 && !have('flint'); i++) {
      const g = await act('mine', { block: 'gravel', dry: true, count: 6, radius: 32, timeoutSeconds: 150 })
      if (!(g.detail && g.detail.dug)) await act('explore', { block: 'gravel', dry: true, radius: 48, stepDistance: 60, timeoutSeconds: 120 })
    }
    if (have('flint') && have('iron_ingot')) await craft('flint_and_steel')
  }
  const r = await act('portal', { mode: 'build', timeoutSeconds: 300 })
  if (r.detail && r.detail.lit) {
    await readMemory()
    if (known.portal && !died && typeof ensurePreNetherKit === 'function') await ensurePreNetherKit()
  }
})

export { scoreInlandWoodDirection, resetWoodSearchState }

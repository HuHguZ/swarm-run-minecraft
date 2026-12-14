'use strict'
// Под землю и наверх: спуск лестницей и подъём к поверхности.
import { NIGHT_DOWN2, OW_DEEP, OW_SHAFT } from './flags'
import { stage, strategyInterrupted, state, sit, died, known, stairEntrance, surfaceShaft, setDescendLava, setFighting, setStairEntrance, setSurfaceShaft } from './state'
import { log } from './log'
import { have, y, dim, COBBLE, LOGS, PICK_STONE, fillerCount, todNow } from './queries'
import { sense, stopLava } from './observe'
import { nightHold } from './stages/table'
import { act } from './act'
import { answerThreat, leaveWater, parseDryLedge, mobInTheWay, cavesFoes, awayFromWater, inlandWaterOrigin } from './danger'
import { recoverGuard } from './guards'
import { walkAway, awayFrom } from './travel'
import { craft, sticks, spares, unclutter, reserve, ensurePick, mineSeenAll, torches } from './kit'
import { structureValue } from './scout'
import * as gameClock from '../src/game-clock'
// ND_OW_IRON_LOOK=1: после колена лестницы ниже y 56 — взгляд на видимую руду. Лестница руду в память не пишет, а штреки
// начинались, оставив жилу в стене вскрытой пещеры позади (оракул 21.10, R64 у спавна трёх сидов: в стенах пещер y16–31 — 50–100 руды,
// в камне y40–55 руды в 3–5× меньше, чем на y8–24).
async function descend (toY, { stopAtLava = false, short = false, wetCluster = false, oreRemaining = null, ironLook = null } = {}) {
  const stratStopped = () => typeof strategyInterrupted !== 'undefined' && !!strategyInterrupted
  const shaftLike = OW_DEEP || process.env.ND_OW_SHAFT_DESCENT === '1'
  // Деревянная кирка годится для камня, но не для жилы железа на пути вниз (W120/s23).
  const missingIronTool = () => (oreRemaining || ironLook) && !have(PICK_STONE) && !have('copper_pickaxe')
  const lookIron = async (left) => {
    if (!left || left() <= 0 || y() >= 56 || died || strategyInterrupted) return
    await act('mine', { block: 'iron_ore,deepslate_iron_ore', count: Math.min(8, left()), radius: 24, dry: true, timeoutSeconds: 90 })
  }
  const dirs = ['north', 'east', 'south', 'west']
  const shore = process.env.ND_DIG_PLUG_WATER === '1' && process.env.ND_DIG_PLUG_WATER_SHORE !== '0' && dim() === 'overworld'
  setDescendLava(null)
  if (shore) {
    await sense()
    if (died || strategyInterrupted) return
    if (sit.surface) await awayFromWater(24, true)
    if (died || strategyInterrupted) return
  }
  // short — короткий спуск маршрута к лаве (≤ 24 бл.): запас дерева на кирки под землёй не нужен (s8-r2-9: reserve → lumber 6
  // брёвен за 109 с перед спуском на 13).
  if (!(short && y() - toY <= 24 && have(PICK_STONE))) await reserve()
  const lavaStop = async r => {
    if (!stopAtLava) return false
    const q = await stopLava(r)
    if (!q) return false
    setDescendLava(q)
    log(`спуск: лава у ${q.x},${q.y},${q.z} — её и надо, спуск кончаю на y ${Math.round(y())}`)
    return true
  }
  let surfaceWet = 0
  const wetStops = []
  // Retreat from the observed wet cluster rather than orbiting its last edge.
  const wetOrigin = last => wetCluster && process.env.ND_OW_IRON_WET !== '0' && wetStops.length ? {
    x: wetStops.reduce((sum, p) => sum + p.x, 0) / wetStops.length,
    z: wetStops.reduce((sum, p) => sum + p.z, 0) / wetStops.length
  } : last
  let caveSkips = 0
  let mobDownStalls = 0
  let lastCaveFoe = null
  const stairTurns = new Map()
  for (let i = 0; i < (oreRemaining ? 16 : process.env.ND_OW_STAIR_TURN === '1' ? 12 : 8) && y() > toY + 2 && (!oreRemaining || oreRemaining() > 0); i++) {
    await recoverGuard()
    if (died) return
    await unclutter()
    await spares(Math.min(260, (y() - toY) * 2 + 60))
    if (!(await ensurePick())) { log('кирки нет и не из чего — вниз не иду'); return }
    if (missingIronTool()) { log('спуск за железом: подходящую кирку не удалось пополнить — возвращаюсь к набору'); return 'needStonePick' }
    if (oreRemaining) {
      await mineSeenAll('iron_ore,deepslate_iron_ore', 24, oreRemaining)
      if (died || strategyInterrupted || oreRemaining() <= 0) return
    }
    let stairsDepth = oreRemaining ? 12 : 24
    let blockedIronShaft = null
    // ND_OW_SHAFT_DESCENT=1: колодец 1×1 вместо лестницы и вне ND_OW_DEEP (лестница — 28.6 % игрового времени скамьи KI/KN, 45 с на вызов,
    // 3.25 с на уровень; колодец ~1–1.5 с): чутьё лавы/воды под ногами и сбоку, пещера — шаг вбок и снова колодец, в пещере — видимая руда.
    if ((OW_DEEP || process.env.ND_OW_SHAFT_DESCENT === '1') && OW_SHAFT) {
      const shTop = state.pos ? { x: Math.floor(state.pos.x), y: Math.floor(state.pos.y), z: Math.floor(state.pos.z) } : null
      const shSurface = sit.surface
      const yBeforeSh = y()
      const sh = await act('tunnel', { direction: 'down', length: Math.min(64, Math.round(y() - toY)), timeoutSeconds: 240 })
      if (died || stratStopped()) return
      // W198 (w197-l3/s2@40.5m Zombie at y=-33): if shaft tunnel(down) is interrupted by TACTICAL, NEVER fall
      // straight through to dig_down(stairs) into the attacking cave pack — sense() and yield if foes or hp<=16!
      if (sh && (sh.status === 'interrupted' || sh.code === 'TACTICAL')) {
        if (typeof sense === 'function') await sense()
        if (died || stratStopped() || (sit.foes ?? 0) > 0 || (state.health ?? 20) <= 16) {
          log(`спуск: колодец прерван тактикой (хп ${Math.round(state.health ?? 0)}, врагов ${sit.foes ?? 0}) — не лезу лесенкой в мобов`)
          return 'interrupted'
        }
      }
      if (shaftLike && shTop && shSurface && sh.detail && (sh.detail.descended || 0) >= 10 && sh.detail.depth && sh.detail.depth.x === shTop.x && sh.detail.depth.z === shTop.z) {
        setSurfaceShaft({ x: shTop.x, z: shTop.z, top: shTop.y, bottom: sh.detail.depth.y })
      }
      if (await lavaStop(sh)) return
      if (missingIronTool()) continue // сначала spares, не пробовать ту же жилу лестницей
      if (shaftLike && /пустота|пещер/.test(String((sh.detail && sh.detail.stopped) || ''))) {
        const o = await act('observe', { radius: 48 })
        const foesNow = cavesFoes(o)
        const nowCaveMs = typeof gameClock !== 'undefined' && typeof gameClock.now === 'function' ? gameClock.now() : Date.now()
        if (foesNow && state.pos) {
          lastCaveFoe = { x: state.pos.x, y: state.pos.y, z: state.pos.z, t: nowCaveMs, who: foesNow }
        }
        const hasShield = have('shield') > 0 || /shield/.test(JSON.stringify(state.offHand || ''))
        const prevFoe = lastCaveFoe
        const sameHostileCave = !foesNow && !hasShield && !!prevFoe && !!state.pos &&
          (nowCaveMs - prevFoe.t) < 60000 &&
          Math.hypot(state.pos.x - prevFoe.x, state.pos.z - prevFoe.z) <= 24 &&
          Math.abs(state.pos.y - prevFoe.y) <= 12
        if (!foesNow && !sameHostileCave) {
          if (!known.portal && have(/bucket$/) < 2 && have(/^(raw_iron|iron_ingot)$/) < 7) await act('mine', { block: 'iron_ore,deepslate_iron_ore', count: 7 - have(/^(raw_iron|iron_ingot)$/), radius: process.env.ND_IRON_WIDE !== '0' ? 24 : 14, timeoutSeconds: 90 })
          if (!known.portal && have(/^(coal|charcoal)$/) < 2) await act('mine', { block: 'coal_ore,deepslate_coal_ore', count: 3, radius: 16, timeoutSeconds: 45 })
        } else if (sameHostileCave) {
          log(`спуск: рядом в этой пещере видел ${prevFoe.who}, без щита вниз за рудой не прыгаю`)
        } else log(`спуск: в пещере ${foesNow} — руду в ней не беру`)
        const lv = (Array.isArray(o.detail && o.detail.blocks) ? o.detail.blocks : []).find(b => b && b.name === 'lava' && b.nearest)
        const foesNear = cavesFoes(o)
        if (lv && foesNear && stopAtLava) log(`спуск: в пещере видна лава ${lv.nearest.x},${lv.nearest.y},${lv.nearest.z}, но там ${foesNear} — мимо, вниз`)
        if (stopAtLava && lv && !foesNear && lv.nearest.y < y() + 4 && Math.hypot(lv.nearest.x - state.pos.x, lv.nearest.z - state.pos.z) <= 32) {
          setDescendLava({ ...lv.nearest })
          log(`спуск: в пещере видна лава ${lv.nearest.x},${lv.nearest.y},${lv.nearest.z} — к ней, спуск кончаю`)
          return
        }
      }
      const shStopped = String((sh.detail && sh.detail.stopped) || '')
      const mobShaftStop = /колодец бросаю|блоках (?:снизу|сверху|впереди)/.test(shStopped)
      if (yBeforeSh - y() >= 2) mobDownStalls = 0
      if (mobShaftStop) {
        mobDownStalls++
        // W190 (w189-l3/slot-4@6.3m Skeleton y=45): 16× повтор tunnel(down) на «spider в 5.x блоках снизу — колодец бросаю»
        // с dy=0 потому что mobInTheWay видел foes===0 за камнем и возвращал true → continue!
        // После 2 остановок подряд уходим вверх+вбок от пещеры с мобами; если вбок без щита тоже мобы — прерываем спуск.
        if (mobDownStalls >= 2) {
          const hasShieldMob = have('shield') > 0 || /shield/.test(JSON.stringify(state.offHand || ''))
          let moved = false
          if (caveSkips < 3) {
            caveSkips++
            await act('tunnel', { direction: 'up', length: 3, timeoutSeconds: 20 })
            for (let k = 0; k < 4 && !moved && !died; k++) {
              const dirAway = dirs[(i + caveSkips + k) % 4]
              const t = await act('tunnel', { direction: dirAway, length: 8, torchEvery: 0, timeoutSeconds: 60 })
              const tStop = String((t.detail && t.detail.stopped) || '')
              const tMob = /блоках (?:впереди|снизу|сверху)|дойдёт до меня|колодец бросаю/.test(tStop)
              moved = ((t.detail && t.detail.walked) || 0) >= 3 && (!tMob || hasShieldMob)
            }
          }
          log(`спуск: колодец ${mobDownStalls}× упёрся в моба (${shStopped.slice(0, 60)}) — ${moved ? 'поднялся и ушёл вбок от пещеры' : 'вбок безопасно не вышло — спуск здесь кончаю'}`)
          mobDownStalls = 0
          if (moved) { i--; continue }
          return 'mobBlocked'
        }
      }
      if (await mobInTheWay(sh)) continue
      if (y() <= toY + 2) break
      if (shaftLike && /пустота|пещер/.test(String((sh.detail && sh.detail.stopped) || ''))) {
        let moved = false
        if (caveSkips < 3) {
          caveSkips++
          await act('tunnel', { direction: 'up', length: 3, timeoutSeconds: 20 })
          for (let k = 0; k < 4 && !moved && !died; k++) {
            const dirAway = dirs[(i + caveSkips + k) % 4]
            const t = await act('tunnel', { direction: dirAway, length: 8, torchEvery: 0, timeoutSeconds: 60 })
            moved = ((t.detail && t.detail.walked) || 0) >= 3
          }
        }
        log(`спуск: колодец вышел в пещеру на y ${Math.round(y())} — ${moved ? 'штрек вбок, колодец оттуда' : 'вбок не вышло — спуск здесь кончаю (лесенкой в пещеру не иду)'}`)
        if (moved) { i--; continue }
        return
      }
      const shWet = /вода (?:у|на) (-?\d+),(-?\d+),(-?\d+)/.exec(String((sh.detail && sh.detail.stopped) || ''))
      if (shWet) wetStops.push({ x: +shWet[1], z: +shWet[3] })
      if (shWet && shaftLike && !known.portal && have(/^bucket$/) && !have('water_bucket')) {
        await act('portal', { mode: 'cast', waterHint: { x: +shWet[1], y: +shWet[2], z: +shWet[3] }, timeoutSeconds: 60 })
        if (have('water_bucket')) log(`спуск: вода у колодца ${shWet[1]},${shWet[2]},${shWet[3]} — ведро полное`)
      }
      if (shWet && y() >= 50 && surfaceWet < 3) {
        const sameIronShaft = () => wetCluster && shTop && state.pos &&
          Math.floor(state.pos.x) === shTop.x && Math.floor(state.pos.z) === shTop.z
        const wetY = y()
        await sense()
        if (sit.surface || y() >= 58) {
          surfaceWet++
          const dry = sh.detail && sh.detail.dryAt
          if (dry && !shore) {
            log(`спуск: вода под дёрном — к сухому возвышению ${dry.x},${dry.y},${dry.z}`)
            const g = await act('goto', { x: dry.x, y: dry.y, z: dry.z, range: 2, timeoutSeconds: 60, surface: 'strict' })
            if (g && g.status === 'done' && !sameIronShaft()) { i--; continue }
          }
          const away = await (shore ? awayFromWater(24 + 12 * surfaceWet) : awayFrom(wetOrigin({ x: +shWet[1], z: +shWet[3] }), 24 + 12 * surfaceWet)).catch(() => null)
          if (wetCluster && (died || strategyInterrupted)) return
          if (away && away.status === 'done' && !sameIronShaft()) { i--; continue }
          if (sameIronShaft()) blockedIronShaft = { ...shTop, y: wetY }
        }
      }
      if (!(sh.detail && sh.detail.stopped) && (sh.detail && sh.detail.descended) > 0) { i--; continue }
      stairsDepth = 6
    }
    let direction = dirs[i % 4]
    if (shore && sit.surface) {
      const o = await act('observe', { radius: 16, fair: true })
      if (died || strategyInterrupted) return
      const water = inlandWaterOrigin(o, state.pos)
      if (water) {
        const dx = state.pos.x - water.x; const dz = state.pos.z - water.z
        direction = Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? 'east' : 'west') : (dz > 0 ? 'south' : 'north')
      }
    }
    // W198 (w197-l3/s2@40.5m Zombie at y=-33): re-check sense() before digging underground stairs so we never
    // launch dig_down straight into cave mobs or at wounded HP (<16) right after a fight!
    if (!sit.surface && typeof sense === 'function') {
      await sense()
      if (died || stratStopped()) return
      if ((sit.foes ?? 0) > 0 && typeof answerThreat === 'function') {
        await answerThreat('mob_attack')
        if (!died) await sense()
      }
      if (died || stratStopped() || (sit.foes ?? 0) > 0 || (state.health ?? 20) < 16) {
        log(`спуск: перед лестницей небезопасно (хп ${Math.round(state.health ?? 0)}, врагов ${sit.foes ?? 0}) — прерываю спуск до восстановления`)
        return 'interrupted'
      }
    }
    const d = await act('dig_down', { mode: 'stairs', depth: Math.min(stairsDepth, y() - toY), torchEvery: have('torch') ? 8 : 0, direction, timeoutSeconds: 300 })
    if (await lavaStop(d)) return
    if (await mobInTheWay(d)) continue
    if (died || stratStopped()) return
    if (d && (d.status === 'interrupted' || d.code === 'TACTICAL')) {
      if (typeof sense === 'function') await sense()
      if (died || stratStopped() || (sit.foes ?? 0) > 0 || (state.health ?? 20) <= 16) {
        log(`спуск: лестница прервана тактикой (хп ${Math.round(state.health ?? 0)}, врагов ${sit.foes ?? 0}) — не продолжаю спуск в мобов`)
        return 'interrupted'
      }
    }
    if (missingIronTool()) continue
    // W184 (w183-l3 s2@11.1m): when dig_down just stopped on water ("вода у 77,25,25"), skip lookIron
    // so we immediately tunnel away from the flooded cave instead of walking back onto a Drowned water edge!
    const digWet = /вода (?:у|на)|под ногами вода|я в воде/.test(String((d.detail && d.detail.stopped) || ''))
    if (!digWet) await lookIron(ironLook)
    if (died) return
    if (d.detail && ((d.detail.dug ?? 0) >= 3 || (d.detail.steps ?? 0) >= 2) && !d.detail.stopped) continue
    const why = String((d.detail && d.detail.stopped) || d.error || '')
    // W137/s14: подъём над водой и неудачная лестница оставляли нас над
    // тем же колодцем. Этап железа сменит колонну до следующего спуска.
    if (blockedIronShaft && state.pos && Math.floor(state.pos.x) === blockedIronShaft.x &&
        Math.floor(state.pos.z) === blockedIronShaft.z && y() >= blockedIronShaft.y &&
        /не смог шагнуть|не углубляется|вода (?:у|на)/.test(why)) {
      throw new Error('не смог отойти от воды — лестница встала в том же колодце')
    }
    const wet = /вода (?:у|на) (-?\d+),(-?\d+),(-?\d+)/.exec(why)
    if ((OW_DEEP || (NIGHT_DOWN2() && sit.night)) && wet && !/под ногами вода|я в воде/.test(why) && state.pos && y() < 55) {
      wetStops.push({ x: +wet[1], z: +wet[3] })
      const opts = [['east', 1, 0], ['west', -1, 0], ['south', 0, 1], ['north', 0, -1]].map(([d, vx, vz]: any) => {
        const nx = state.pos.x + vx * 12; const nz = state.pos.z + vz * 12
        return { d, score: Math.min(...wetStops.map(w => Math.hypot(w.x - nx, w.z - nz))) }
      }).sort((a, b) => b.score - a.score)
      await spares(80)
      await act('tunnel', { direction: opts[0].d, length: 12, torchEvery: 0, timeoutSeconds: 90 })
      continue
    }
    // ND_OW_STAIR_TURN=1: вода сбоку у ступени (водоносные пещеры y48–63 — у спавна трёх играбельных сидов 10–15 % объёма, «вода у …» —
    // первая причина стопа дневного спуска, 324 за C12/R/C5/D0) — сперва другие стороны лестницы с того же места; отход поверху на 24 бл. —
    // после трёх мокрых поворотов в этой клетке.
    if (process.env.ND_OW_STAIR_TURN === '1' && wet && !/под ногами вода|я в воде/.test(why) && state.pos) {
      const here = `${Math.floor(state.pos.x)},${Math.floor(state.pos.y)},${Math.floor(state.pos.z)}`
      const n = (stairTurns.get(here) || 0) + 1
      stairTurns.set(here, n)
      if (n <= 3) {
        wetStops.push({ x: +wet[1], z: +wet[3] })
        log(`спуск: вода у ${wet[1]},${wet[2]},${wet[3]} — лестницу поворачиваю отсюда (${n}-й поворот)`)
        continue
      }
    }
    if (wet || /под ногами вода|я в воде/.test(why)) {
      // Ночью поверху каждый переход к сухому месту — под мобами (cl-p 14.10: 6 попыток у болота, смерть): после второго отказа
      // спуск ночью здесь кончаю — главный цикл держит ночь в коробке.
      if (wet) wetStops.push({ x: +wet[1], z: +wet[3] })
      // Отход на 24 бл. ночью — ~12 с поверху (цена structure-value.NIGHT_SECONDS за секунду), коробка до рассвета — вся ночь
      // впустую (g3-s3-1 14.10: после второго отказа 9 мин ночи в коробке поверху, NO_BLOCKS, прогон без железа). Отход дороже
      // ожидания, враги рядом или пятый мокрый отказ подряд — тогда коробка (cl-p: шесть попыток у болота — смерть).
      if (nightHold() && wetStops.length >= 2) {
        await sense()
        const t = todNow()
        const toDawn = t !== null && t >= 11840 && t < 23460 ? (23460 - t) / 20 : 0
        const risk = 12 * structureValue.NIGHT_SECONDS
        if (wetStops.length >= 5 || (sit.foes ?? 0) > 0 || toDawn < risk) throw new Error('ночь, вода под дёрном — вниз здесь не выйдет, до рассвета в укрытии')
        log(`ночь: вода под дёрном — отхожу на 24 бл. (≈ ${risk} с риска поверху против ${Math.round(toDawn)} с до рассвета)`)
      }
      let away: any = null
      try {
        away = await (shore ? awayFromWater(24) : awayFrom(wetOrigin(wet ? { x: +wet[1], z: +wet[3] } : null), 24))
      } catch (e: any) {
        if (e && e.stopCampaign) throw e
        throw new Error(`не смог отойти от воды — спуск здесь прекращаю (${String((e && e.message) || e).slice(0, 100)})`)
      }
      if (away?.status !== 'done') throw new Error('не смог отойти от воды — спуск здесь прекращаю')
      continue
    }
    if (/бьёт с дистанции|стреляет/.test(why)) {
      setFighting(true)
      try { await answerThreat() } finally { setFighting(false) }
      if (died) return
      try { await awayFrom(null, 20) } catch (e: any) { if (e && e.stopCampaign) throw e; return }
      continue
    }
    if (/пещер|пустот|лава/.test(why)) {
      await spares(80)
      await act('tunnel', { direction: dirs[i % 4], length: 8, torchEvery: 0, timeoutSeconds: 90 })
      continue
    }
    await spares(120)
    if (!sit.surface && typeof sense === 'function') {
      await sense()
      if (died || stratStopped() || (sit.foes ?? 0) > 0 || (state.health ?? 20) < 16) {
        log(`спуск: перед запасной лестницей небезопасно (хп ${Math.round(state.health ?? 0)}, врагов ${sit.foes ?? 0}) — прерываю спуск`)
        return 'interrupted'
      }
    }
    const d2 = await act('dig_down', { mode: 'stairs', depth: Math.min(12, y() - toY), direction: dirs[i % 4], torchEvery: have('torch') ? 8 : 0, timeoutSeconds: 240 })
    if (died || stratStopped()) return
    if (d2 && (d2.status === 'interrupted' || d2.code === 'TACTICAL')) {
      if (typeof sense === 'function') await sense()
      if (died || stratStopped() || (sit.foes ?? 0) > 0 || (state.health ?? 20) <= 16) {
        log(`спуск: запасная лестница прервана тактикой (хп ${Math.round(state.health ?? 0)}, врагов ${sit.foes ?? 0}) — прерываю спуск`)
        return 'interrupted'
      }
    }
    if (missingIronTool()) continue
    const digWet2 = /вода (?:у|на)|под ногами вода|я в воде/.test(String((d2 && d2.detail && d2.detail.stopped) || ''))
    if (!digWet2) await lookIron(ironLook)
    await torches()
  }
}
// ND_OW_SHAFT_HOME=1: спускался колодцем (ND_OW_SHAFT_DESCENT) — наверх своим колодцем (scout.climbOwnShaft: колонна с четырьмя
// стенами, столб под ноги), а не поиск подъёма в незнакомой пещере (owF1-01: подъём столбом у сталагмитов — смерть на 28-й мин).
async function shaftHome () {
  if (!surfaceShaft || sit.surface || dim() !== 'overworld' || y() >= surfaceShaft.top - 4) return false
  const scout: typeof import('./scout') = require('./scout')
  if (!(await scout.climbOwnShaft('наверх'))) return false
  await sense()
  return !!sit.surface
}
// Защита от зацикливания surface на месте без вертикального прогресса (W2-1: слот 4 — 1045× surface за 24 мин).
const SURFACE_LATERAL_DIRS: Array<[number, number]> = [
  [1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, 1], [-1, -1], [1, -1]
]
let surfaceZeroSpot: { x: number; y: number; z: number; fillers: number; hasPick: boolean; headingIdx: number } | null = null
function resetSurfaceStallState () {
  surfaceZeroSpot = null
  handPillarCarry = false
  owStairBlocked = null
}
function isSurfaceZeroProgress (r: any, from: any, nowPos: any): boolean {
  const d = (r && r.detail) || {}
  const why = String(d.stopped || '')
  const note = String(d.note || '')
  const dy = from && nowPos ? nowPos.y - from.y : (Number(d.climbed) || 0)
  const climbed = Number(d.climbed) || 0
  if (d.out) return false
  if (climbed > 0 || dy >= 0.75) return false
  return /не поднялся ни на блок|вверх ни на блок|Кирки нет вовсе|звать ещё раз.*бесполезно|строить нечем|нечем строить/.test(`${why} ${note}`)
}
async function escapeSurfaceZeroProgress (from: any, hasPick: boolean, left: (s: number) => number, gatherTried: boolean): Promise<boolean> {
  if (died || strategyInterrupted || !left(1)) return false
  const fillNow = typeof fillerCount === 'function' ? fillerCount() : 0
  // 1) Без блоков — сначала накопать 4 мягких блока (земля/песок/гравий) рукой (или породы киркой).
  if (!gatherTried && fillNow < 4) {
    const block = hasPick
      ? 'dirt,grass_block,sand,red_sand,gravel,stone,cobblestone,andesite,diorite,granite,tuff,sandstone'
      : 'dirt,grass_block,sand,red_sand,gravel,coarse_dirt,podzol,rooted_dirt,clay'
    log(`подъём без прогресса: блоков ${fillNow} — добываю 4 мягких блока${hasPick ? '' : ' рукой'}`)
    await act('mine', { block, count: 4, radius: 12, dry: true, timeoutSeconds: left(25) })
    if (died || strategyInterrupted) return false
    await sense()
    if (sit.surface) { surfaceZeroSpot = null; return true }
  }
  // 2) Уйти в сторону на 24–32 блока из-под навеса / выемки, меняя направление по кругу.
  const idx = surfaceZeroSpot ? surfaceZeroSpot.headingIdx : 0
  const origin = state.pos ? { ...state.pos } : from
  if (origin && left(5)) {
    const [dx, dz] = SURFACE_LATERAL_DIRS[idx % SURFACE_LATERAL_DIRS.length]
    const norm = Math.hypot(dx, dz) || 1
    const dist = 28
    const tx = Math.round(origin.x + (dx / norm) * dist)
    const tz = Math.round(origin.z + (dz / norm) * dist)
    if (surfaceZeroSpot) surfaceZeroSpot.headingIdx = (idx + 1) % SURFACE_LATERAL_DIRS.length
    log(`подъём без вертикального прогресса — ухожу вбок на ${dist} бл. к ${tx},${Math.round(origin.y)},${tz}`)
    const g = await act('goto', { x: tx, y: Math.round(origin.y), z: tz, range: 3, timeoutSeconds: left(30), surface: false })
    if (died || strategyInterrupted || g?.status === 'interrupted') return false
    await sense()
    if (sit.surface) { surfaceZeroSpot = null; return true }
    const moved = state.pos ? Math.hypot(state.pos.x - origin.x, state.pos.z - origin.z) : 0
    if (moved < 6 && left(10) && typeof walkAway === 'function') {
      await walkAway(28, Math.PI / 2)
      if (died || strategyInterrupted) return false
      await sense()
      if (sit.surface) { surfaceZeroSpot = null; return true }
    }
    if (state.pos && Math.hypot(state.pos.x - origin.x, state.pos.z - origin.z) >= 8) {
      surfaceZeroSpot = null
    }
  }
  return !!sit.surface
}
// A failed route is unavailable only while its observed origin and entrance are unchanged.
let owStairNoProgress = ''
let handPillarCarry = false
let owStairBlocked = null
let starveShift = 0
async function toSurface (tries = 4, deadline = Infinity) {
  const left = seconds => Math.max(0, Math.min(seconds, (deadline - gameClock.now()) / 1000))
  if (!left(1)) return false
  // В Аду «поверхности» нет: подъём строил столб в открытое — под шары ифритов (c87-int3-s20: FindFood у крепости, смерть) и к пиглинам
  // (b86-int10-s22: столб на 20, пиглин). Звали охота (food), новый обзор (idle) — в Аду им подъём не нужен.
  if (dim() === 'the_nether') { log('наверх: в Аду поверхности нет — не поднимаюсь'); return false }
  await sense()
  if (sit.surface) {
    if (typeof surfaceZeroSpot !== 'undefined') surfaceZeroSpot = null
    if (typeof handPillarCarry !== 'undefined') handPillarCarry = false
    if (typeof owStairBlocked !== 'undefined') owStairBlocked = null
    return true
  }
  if (sit.inWater) {
    await leaveWater()
    await sense()
    if (died || sit.inWater) return false
  }
  // W172 (w171-l3 s2@36..150m: returned to OW portal at y=-54 with 0 pickaxes and climbed bare-handed through deepslate):
  // if underground below y=0 with 0 pickaxes and materials in bag to craft a pickaxe, craft it BEFORE climbing!
  if (!died && !sit.surface && y() < 0 && typeof have === 'function' && !have(/_pickaxe$/) && typeof ensurePick === 'function') {
    const logRe = typeof LOGS !== 'undefined' ? LOGS : /_(?:log|stem)$/
    const canMakeStone = have(/^(cobblestone|cobbled_deepslate|blackstone)$/) >= 3 && (have('stick') >= 2 || have(logRe) > 0 || have(/_planks$/) >= 2)
    const canMakeWood = have(logRe) * 4 + have(/_planks$/) >= 5
    if (canMakeStone || canMakeWood) {
      await ensurePick()
      await sense()
      if (died) return false
    }
  }
  // Повторный вызов toSurface из той же тупиковой точки без новых блоков/кирки — не спамим surface,
  // сразу копаем 4 блока или уходим вбок на 28 блоков.
  if (typeof surfaceZeroSpot !== 'undefined' && surfaceZeroSpot && state.pos && typeof escapeSurfaceZeroProgress === 'function') {
    const sameSpot = Math.hypot(state.pos.x - surfaceZeroSpot.x, state.pos.y - surfaceZeroSpot.y, state.pos.z - surfaceZeroSpot.z) < 6
    const hasPickNow = typeof have === 'function' ? have(/_pickaxe$/) > 0 : false
    const fillNow = typeof fillerCount === 'function' ? fillerCount() : 0
    if (sameSpot && fillNow <= surfaceZeroSpot.fillers && hasPickNow === surfaceZeroSpot.hasPick) {
      log('наверх: эта точка уже дала 0 прогресса — сразу ухожу вбок / добираю блоки вместо повтора surface')
      return escapeSurfaceZeroProgress({ ...state.pos }, hasPickNow, left, false)
    }
    if (!sameSpot || fillNow > surfaceZeroSpot.fillers || hasPickNow !== surfaceZeroSpot.hasPick) {
      surfaceZeroSpot = null
    }
  }
  // Подъём своим колодцем (если спускались колодцем 1×1 и хватает блоков) — безусловно по умолчанию (ND_OW_SHAFT_HOME=0 — выкл.),
  // иначе при ND_OW_SHAFT_DESCENT=1 stairEntrance=null и подъём уходил в слепой act('surface') посреди чужой пещеры.
  if (typeof shaftHome === 'function' && (typeof process === 'undefined' || process.env.ND_OW_SHAFT_HOME !== '0') && await shaftHome()) return true
  const e = stairEntrance
  const stairKey = e ? `${e.dim}:${e.x},${e.y},${e.z}` : ''
  const blockedRec = typeof owStairBlocked !== 'undefined' ? owStairBlocked : null
  // W130/s5: подъём вывел выше и дальше от недоступной лестницы. Возврат по вырытому
  // ходу потерял 16 уровней. Снова проверим вход, когда окажемся ближе к нему.
  const stairDistance = e && state.pos ? Math.hypot(e.x - Math.floor(state.pos.x), e.z - Math.floor(state.pos.z)) : Infinity
  // W166 (w165 s2@90..92.2m): never walk across a high mountain ridge (y>=90) to a distant stairEntrance 15+ bl. higher.
  const highCliffStair = !!(e && state.pos && y() >= 90 && (e.y - y()) >= 15 && stairDistance >= 16)
  // W176 (w175-l3 s4@15..16.3m: hp=2 in cave (195,20,-79) -> toSurface walked 75 bl. via goto(walkOnly)
  // toward stairEntrance (152,72,-45) straight into cave mob -> DIED): at critical HP (<=6) underground,
  // never march > 12 bl. horizontally through a dark cave to a distant stairEntrance!
  const lowHpFarStair = (state.health ?? 20) <= 6 && stairDistance > 12
  const stairSkip = highCliffStair || lowHpFarStair || !!(blockedRec && blockedRec.key === stairKey && (
    (blockedRec.fails >= 2 && (gameClock.now() - blockedRec.at) < 180000) ||
    (state.pos && Math.floor(state.pos.y) > blockedRec.y && stairDistance > blockedRec.distance)))
  const retryCause = typeof process !== 'undefined' && process.env.ND_OW_STAIR_RETRY_CAUSE === '1' && dim() === 'overworld' && e && state.pos
    ? JSON.stringify([dim(), Math.floor(state.pos.x), Math.floor(state.pos.y), Math.floor(state.pos.z), e.dim, e.x, e.y, e.z]) : ''
  // ND_OW_STAIR_HOME=1: своя лестница дальше 64 бл. (два штрека по 32) — всё ещё дешевле нового колодца сквозь песок или дно.
  if (!stairSkip && (!retryCause || retryCause !== owStairNoProgress) && !sit.surface && e && e.dim === dim() && state.pos && e.y > y() + 2 && Math.hypot(e.x - state.pos.x, e.z - state.pos.z) <= (typeof process !== 'undefined' && process.env.ND_OW_STAIR_HOME === '1' ? 160 : 64)) {
    log(`наверх своей лестницей к ${e.x},${e.y},${e.z}`)
    const stairFrom = { ...state.pos }
    const walkOwn = typeof process !== 'undefined' && process.env.ND_OW_BURIAL_STEP === '1'
    const stairs = await act('goto', { x: e.x, y: e.y, z: e.z, range: 1, timeoutSeconds: left(90), ...(walkOwn ? { walkOnly: true } : {}) })
    if (died) return false
    // W140 P1 + W158: своя вырытая лестница (goto walkOnly) прервана — при TACTICAL (моб/урон на лестнице)
    // немедленно выходим, чтобы сработала обработка угрозы (не запускать tunnel up 24 под ударами!).
    // При не-тактическом прерывании (cancelled/timeout) — fallback подъёма без повтора walkOnly.
    const stairTactical = stairs.code === 'TACTICAL' || /tactical|тактик/i.test(String(stairs.detail?.stopped || stairs.error || ''))
    if (walkOwn && stairs.status === 'interrupted' && stairTactical) return false
    if (walkOwn && stairs.status === 'interrupted' && !sit.surface) {
      if (typeof owStairBlocked !== 'undefined') {
        const prev = owStairBlocked
        owStairBlocked = { key: stairKey, fails: prev && prev.key === stairKey ? prev.fails + 1 : 1,
          at: gameClock.now(), y: Math.floor(stairFrom.y), distance: stairDistance }
      }
      log(`своя лестница прервана (${String(stairs.detail?.stopped ?? 'interrupted').slice(0, 60)}) — fallback подъёма, walkOnly не повторяю`)
      if (sit.inWater && typeof leaveWater === 'function') await leaveWater()
      await sense()
      if (!sit.surface && !died && left(10) >= 10) {
        await act('tunnel', { direction: 'up', length: 24, torchEvery: 0, timeoutSeconds: left(45) })
        if (died) return false
        await sense()
        if (sit.surface) return true
      }
      // не return false — падаем в общий цикл подъёма ниже
    } else if (walkOwn && stairs.detail?.code === 'ROUTE_BLOCKED') {
      log(`own stairs blocked: ${stairs.detail.stopped}`)
    }
    await sense()
    const stairGainedY = state.pos && stairFrom ? state.pos.y - stairFrom.y : 0
    if (typeof owStairBlocked !== 'undefined') {
      if (stairs?.detail?.code === 'ROUTE_BLOCKED' && !sit.surface && stairGainedY < 4) {
        const prev = owStairBlocked
        const farDeepStair = !!(e && state.pos && Math.hypot(e.x - state.pos.x, e.z - state.pos.z) > 72 && (e.y - y()) > 70)
        const fails = farDeepStair ? 2 : (prev && prev.key === stairKey ? prev.fails + 1 : 1)
        owStairBlocked = { key: stairKey, fails, at: gameClock.now(), y: Math.floor(stairFrom.y), distance: stairDistance }
      } else if (sit.surface || stairGainedY >= 4) {
        owStairBlocked = null
      }
    }
    if (retryCause) owStairNoProgress = state.pos && ['x', 'y', 'z'].every(axis => Math.floor(state.pos[axis]) === Math.floor(stairFrom[axis])) && !sit.surface
      ? retryCause : ''
    if (sit.surface) {
      if (typeof handPillarCarry !== 'undefined') handPillarCarry = false
      if (typeof owStairBlocked !== 'undefined') owStairBlocked = null
      return true
    }
  }
  let stalled = 0
  let shovelTried = false
  let blocksTried = false
  let handPillarTried = false
  let ironSmeltTried = false
  const wetTried = new Set()
  for (let i = 0; i < tries; i++) {
    await sense()
    if (sit.surface) return true
    // W179 (w178-l3 s3@57.8m: returned from Nether at y=-3 with food=5, 0 food -> wood/toSurface kept climbing onto
    // NIGHT surface y=66 into 3 Skeletons unable to sprint -> DIED): stop non-food stages before breaking out onto
    // night surface (y>=36) when hungry (food<=6, no sprint) and carrying 0 food! (Preserves W130/s6 food night exit.)
    const noFoodClimb = typeof have === 'function' && have(/^(cooked_|bread|baked_potato|apple|golden_apple|carrot|melon_slice|pumpkin_pie|mushroom_stew|rabbit_stew|beetroot_soup|sweet_berries|glow_berries|dried_kelp|beef|porkchop|mutton|chicken|rabbit|cod|salmon)/) === 0
    if (dim() === 'overworld' && sit.night && !sit.surface && y() >= 36 && (state.food ?? 20) <= 6 && noFoodClimb &&
        (typeof stage === 'undefined' || stage !== 'food')) {
      log(`подъём: ночь и сытость ${Math.round(state.food ?? 0)} ≤ 6 без еды (нет спринта) на y ${Math.round(y())} — на ночную поверхность под врагов не вылезаю`)
      return false
    }
    if (!left(1)) return false
    await spares(120)
    let pick = await ensurePick()
    // W179 (w178-l3 s2@99.3m: returned from Nether at (56,-54,-105) with food=4, 0 food -> surface stepped into
    // 4-mob cave at y=-43 -> DIED): when deep underground (y<36) unable to sprint (food<=6, 0 food) with pick + blocks,
    // climb upward inside a sealed 1x1 vertical shaft (tunnel up) instead of open cave surface()!
    if (dim() === 'overworld' && !sit.surface && !sit.inWater && !died && y() < 36 &&
        (state.health ?? 20) > 4 && (state.food ?? 20) <= 6 && noFoodClimb && pick &&
        (typeof fillerCount === 'function' ? fillerCount() >= 12 : true) && left(20) >= 20) {
      const yBeforeShaft = y()
      log(`подъём: сытость ${Math.round(state.food ?? 0)} ≤ 6 без еды на y ${Math.round(yBeforeShaft)} — поднимаюсь закрытым столбом (tunnel up) без выхода в пещеры`)
      await act('tunnel', { direction: 'up', length: 24, timeoutSeconds: left(90) })
      if (died) return false
      await sense()
      if (sit.surface) return true
      if (y() - yBeforeShaft >= 2) continue
    }
    // W76 (w75-l3-fullrun slot-3@79..149m: 69 min hand-climb from y=-54 while carrying raw_iron×3, coal×3, furnace×1, stick×2):
    // before falling back to bare-handed stone/deepslate climbing, smelt raw_iron->iron_pickaxe in place when furnace+fuel+sticks exist!
    if (!pick && !ironSmeltTried && !died && typeof dim === 'function' && dim() === 'overworld' &&
        typeof have === 'function' && typeof craft === 'function' &&
        have('iron_ingot') + have('raw_iron') >= 3 &&
        (have('crafting_table') > 0 || have(/_planks$/) + 4 * have(LOGS) >= 4) &&
        (have('stick') >= 2 || have(/_planks$/) >= 2 || have(LOGS) >= 1) &&
        (have('iron_ingot') >= 3 || (
          (have('furnace') > 0 || (typeof COBBLE !== 'undefined' && have(COBBLE) >= 8)) &&
          (have('coal') + have('charcoal') >= 1 || have(/^(?!.*(?:crimson|warped)).*_(?:log|wood|planks)$/) >= 2)
        )) && left(35) >= 35) {
      ironSmeltTried = true
      const needSmelt = Math.max(0, 3 - have('iron_ingot'))
      if (needSmelt > 0) {
        if (!have('furnace') && typeof COBBLE !== 'undefined' && have(COBBLE) >= 8) await craft('furnace')
        if (!died && have('furnace') > 0) {
          log(`подъём: кирки нет, но есть raw_iron (${have('raw_iron')}) и печь — плавлю ${needSmelt} слитк. для iron_pickaxe вместо подъёма рукой`)
          await act('smelt', { input: 'raw_iron', count: needSmelt, timeoutSeconds: left(120) })
        }
      }
      if (!died && have('iron_ingot') >= 3) {
        if (have('stick') < 2 && typeof sticks === 'function') await sticks(2)
        if (!died && have('stick') >= 2 && await craft('iron_pickaxe')) pick = true
      }
      if (!pick && !died) pick = await ensurePick()
    }
    if (!left(1)) return false
    if (!pick) log('кирки нет и не из чего — лезу наверх рукой (камень 7.5 с за блок)')
    const from = state.pos && { ...state.pos }
    if (pick && typeof handPillarCarry !== 'undefined') handPillarCarry = false
    // W25 (w24-l3-fullrun slot-1) + W29 (w28-l3-fullrun slot-2): on follow-up hand-climb rounds (i > 0) or
    // subsequent toSurface() calls after an incomplete/interrupted hand climb with ample filler blocks,
    // use preferPillar:true (1 block/level instead of 3-block/level staircase = ~4.5x faster).
    // W34 (w33-l3-fullrun slot-2@20.7m suffocated in a wall): at low HP (<= 10), climb via staircase (preferPillar:false)
    // instead of a 1x1 vertical pillar directly underneath overhead gravel/sand pockets that drop onto our head!
    const lowHpClimb = (state.health ?? 20) <= 10
    const carryPillar = !pick && typeof handPillarCarry !== 'undefined' && !!handPillarCarry
    const handBlocks = !pick && typeof fillerCount === 'function' && fillerCount() >= 16
    const usePillar = !lowHpClimb && (pick || ((i > 0 || carryPillar) && handBlocks))
    // W129/s4: бюджет стратегии может закончиться до ответа surface. Следующий вызов
    // всё равно должен помнить попытку лестницы и заново оценить запас блоков и здоровье.
    if (handBlocks && typeof handPillarCarry !== 'undefined') handPillarCarry = true
    let r = await act('surface', { timeoutSeconds: left(pick ? 120 : 600), hand: !pick, preferPillar: usePillar })
    if (died) return false
    if (r.detail?.out) {
      if (typeof handPillarCarry !== 'undefined') handPillarCarry = false
      if (typeof owStairBlocked !== 'undefined') owStairBlocked = null
    }
    // W15-2b (Slot 4 98m loop): if hand-climb without preferPillar stalls with 0 vertical progress while
    // carrying blocks (e.g. cobblestone×122), try preferPillar:true once before lateral cave escape!
    if (!pick && !handPillarTried && r.status !== 'interrupted' && !r.detail?.out && left(10) >= 10 &&
        (typeof fillerCount === 'function' ? fillerCount() : 0) >= 8 &&
        typeof isSurfaceZeroProgress === 'function' && isSurfaceZeroProgress(r, from, state.pos)) {
      handPillarTried = true
      log(`подъём без кирки встал, а блоков ${fillerCount()} — пробую столб/уступы (preferPillar: true)`)
      r = await act('surface', { timeoutSeconds: left(120), hand: true, preferPillar: true })
      if (died) return false
      if (r.detail?.out) {
        if (typeof surfaceZeroSpot !== 'undefined') surfaceZeroSpot = null
        if (typeof handPillarCarry !== 'undefined') handPillarCarry = false
        return true
      }
      if (r.status !== 'interrupted' && from && state.pos && state.pos.y - from.y >= 0.75) continue
    }
    // W182 (w181-l3 s3@21.8m drowned at (214,48,-294): surface interrupted by TACTICAL with "голова под водой"
    // and dryLedge=(205,45,-293) -> goto(surface:false) died on preflight while drowning!):
    // when submerged head-under-water on an interrupted/TACTICAL surface (or critical air), NEVER run goto(dryLedge);
    // immediately get air via leaveWater() (preserves W11-3c where sit.inWater=false & no submerged note)!
    const submergedHead = !!(sit.inWater || /голова под водой|всё ещё в воде/i.test(String((r.detail && r.detail.note) || '')))
    if (submergedHead && !died && !strategyInterrupted && (
      r.status === 'interrupted' || r.code === 'TACTICAL' ||
      (state.tactics?.threatLevel ?? 0) >= 2 ||
      (typeof state.oxygen === 'number' && state.oxygen <= 10)
    )) {
      log('подъём: голова под водой после прерванного surface — без goto(dryLedge), немедленный выход за воздухом (leaveWater)')
      if (typeof leaveWater === 'function') await leaveWater()
      if (died || strategyInterrupted) return false
      await sense()
      if (sit.surface) { if (typeof surfaceZeroSpot !== 'undefined') surfaceZeroSpot = null; return true }
      if (sit.inWater) return false
      continue
    }
    // W11-3 (Slot 1 +15m): if surface reported an explicit dry-ledge coordinate in its note
    // (even on a tactical interrupt while submerged), follow it with goto(surface:false) instead of aborting!
    const dryLedge = typeof parseDryLedge === 'function' ? parseDryLedge(r) : null
    if (dryLedge && !strategyInterrupted && left(5) >= 5) {
      log(`подъём: surface указал сухое место ${dryLedge.x},${dryLedge.y},${dryLedge.z} — выхожу туда (goto surface:false)`)
      await act('goto', { x: dryLedge.x, y: dryLedge.y, z: dryLedge.z, range: 1, surface: false, timeoutSeconds: left(25) })
      if (died || strategyInterrupted) return false
      await sense()
      if (sit.surface) { if (typeof surfaceZeroSpot !== 'undefined') surfaceZeroSpot = null; return true }
      continue
    }
    if (r.status === 'interrupted') return false
    if (r.detail && r.detail.out) {
      // W166 (w165 s2@90m): once surface already reached open sky away from the old staircase entrance,
      // retire the stale stairEntrance so a follow-up toSurface() cannot walk across a mountain cliff to it.
      if (e && state.pos && (Math.hypot(e.x - state.pos.x, e.z - state.pos.z) > 12 || (e.y - y()) >= 10)) {
        if (typeof setStairEntrance === 'function') setStairEntrance(null)
        if (typeof owStairBlocked !== 'undefined') {
          owStairBlocked = { key: stairKey, fails: 2, at: gameClock.now(), y: Math.floor(state.pos.y), distance: stairDistance }
        }
      }
      return true
    }
    if (!left(1)) return false
    // An open space under a sand overhang needs a lateral exit, not another identical vertical dig.
    // W25 (w24-l3-fullrun slot-1, 40m hand-climb loop): NEVER walk back down to from.y when surface()
    // already climbed >= 2 blocks vertically!
    const why0 = String((r.detail && r.detail.stopped) || '')
    // W35 (w34-l3-fullrun slot-4@120.9m): at critical HP (<=4, "здоровья 1 — критически мало"),
    // NEVER walk 12-28 blocks sideways through a dark cave into 3 zombies!
    // W53 (w52-l3-fullrun slot-3@107..150m: hp=1, food=0 at y=-54 after Nether return):
    // if starving (0 food, hunger<18) in OW daytime with pickaxe & >=12 filler blocks, climb upward in a sealed
    // 1x1 shaft (tunnel up, allowLowHp:true) toward daytime surface food instead of freezing for 43m!
    if ((state.health ?? 20) <= 4 && /критически мало/.test(why0) && !sit.surface) {
      const hasAnyFood = typeof have === 'function' && have(/^(cooked_|bread|baked_potato|apple|golden_apple|carrot|melon_slice|pumpkin_pie|mushroom_stew|rabbit_stew|beetroot_soup|sweet_berries|glow_berries|dried_kelp|beef|porkchop|mutton|chicken|rabbit|cod|salmon)/) > 0
      const canShaftStarve = dim() === 'overworld' && !sit.night && !sit.inWater && (sit.foes ?? 0) === 0 && (state.food ?? 20) < 18 &&
        !hasAnyFood && typeof have === 'function' && have(/_pickaxe$/) > 0 &&
        (typeof fillerCount === 'function' ? fillerCount() >= 12 : false) && left(20) >= 20
      if (canShaftStarve) {
        log(`подъём: при хп ${Math.round(state.health ?? 0)} и 0 еды поднимаюсь закрытым колодцем 1×1 вверх (tunnel up) к еде`)
        // W78 (w77-l3-fullrun slot-4@65..103m: 40 min lost climbing 1 block per stage turn because starvation ticks
        // at hp 2->1 stopped tunnel up after dy=1 < 2): chain up to 4 tunnel-up legs while dy>=1 and continue outer loop!
        let starveClimbed = 0
        let lastUpRes = null
        for (let upLeg = 0; upLeg < 4 && !died && !sit.surface && left(15) >= 15; upLeg++) {
          const upBefore = state.pos && { ...state.pos }
          lastUpRes = await act('tunnel', { direction: 'up', length: 24, timeoutSeconds: left(90), allowLowHp: true })
          if (died) return false
          await sense()
          if (sit.surface) return true
          const dyUp = upBefore && state.pos ? state.pos.y - upBefore.y : 0
          if (dyUp >= 1) {
            starveClimbed += dyUp
            continue
          }
          break
        }
        if (starveClimbed >= 1) continue
        // W69 (w68-l3-fullrun slot-3@64.1m WATCHDOG:food, 2 551 lines): when tunnel up (allowLowHp) stops immediately
        // on overhead water/lava/falling blocks ("water за потолком — не вскрываю"), dig a sealed 8-bl. horizontal
        // shift (allowLowHp: true) away from the ceiling fluid before retrying tunnel up!
        const upWhy = String((lastUpRes && lastUpRes.detail && lastUpRes.detail.stopped) || (lastUpRes && lastUpRes.error) || '')
        if (!died && !sit.inWater && !(sit.foes > 0) && /water|вода|lava|лава|сыплется/i.test(upWhy) && left(15) >= 15) {
          const shiftDirs = ['east', 'south', 'west', 'north']
          // Под широким озером четыре удачных поворота возвращали к первому колодцу.
          const sDir = shiftDirs[(typeof starveShift !== 'undefined' ? starveShift : i) % shiftDirs.length]
          const shiftBefore = state.pos && { ...state.pos }
          log(`подъём: колодец 1×1 упёрся в потолок (${upWhy.slice(0, 60)}) — смещаюсь закрытым штреком 8 бл. (${sDir}) из-под воды`)
          await act('tunnel', { direction: sDir, length: 8, torchEvery: 0, timeoutSeconds: left(45), allowLowHp: true })
          if (died) return false
          await sense()
          if (sit.surface) return true
          if (shiftBefore && state.pos && Math.hypot(state.pos.x - shiftBefore.x, state.pos.z - shiftBefore.z) >= 2.5) continue
          if (typeof starveShift !== 'undefined') starveShift++
        }
      }
      log(`подъём остановлен при критически малом хп (${Math.round(state.health ?? 0)}) — вглубь пещеры вбок не иду`)
      return false
    }
    const climbedUp = !!(from && state.pos && state.pos.y - from.y >= 2)
    if (r.detail?.pit === false && from && !climbedUp) {
      const [dx, dz] = [[1, 0], [0, 1], [-1, 0], [0, -1]][i % 4]
      await act('goto', { x: from.x + dx * 12, y: from.y, z: from.z + dz * 12, range: 2, timeoutSeconds: left(20), surface: 'strict' })
      await sense()
      if (sit.surface) return true
      continue
    }
    if (/лопат[аы]? в рюкзаке нет|нужна лопата|_shovel/.test(why0) && !have(/_shovel$/) && !shovelTried) {
      shovelTried = true
      await sticks(2)
      if (await craft(have(COBBLE) >= 1 ? 'stone_shovel' : 'wooden_shovel')) { log('сделал лопату — снег сверху копается'); continue }
    }
    // W164 (w163-l3-fullrun s2@21.4m drown at (177,45,-152)): if surface stopped while still submerged
    // ("голова под водой" / sit.inWater), get air FIRST via leaveWater instead of running 3x water-blocked
    // tunnel/dig_down calls underwater until drowning!
    const submergedNote = /голова под водой|всё ещё в воде/i.test(String((r.detail && r.detail.note) || ''))
    if (!died && (sit.inWater || submergedNote)) {
      log('подъём: всё ещё под водой — сперва выхожу за воздухом (leaveWater), не копаю штреки под водой')
      if (typeof leaveWater === 'function') await leaveWater()
      if (died) return false
      await sense()
      if (sit.surface) return true
      if (sit.inWater) return false
      continue
    }
    const wet = /вода (?:у|на) (-?\d+),(-?\d+),(-?\d+)/.exec(String((r.detail && r.detail.stopped) || ''))
    if (wet && state.pos) {
      const dx = state.pos.x - +wet[1]
      const dz = state.pos.z - +wet[3]
      let dir = Math.abs(dx) >= Math.abs(dz) ? (dx >= 0 ? 'east' : 'west') : (dz >= 0 ? 'south' : 'north')
      if (Math.hypot(dx, dz) < 1 || wetTried.has(dir)) dir = ['east', 'south', 'west', 'north'].find(d => !wetTried.has(d)) || dir
      wetTried.add(dir)
      const before = state.pos && { ...state.pos }
      const t = await act('tunnel', { direction: dir, length: 10, torchEvery: 0, timeoutSeconds: left(90), ...(!pick ? { hand: true } : {}) })
      const tWhy = String((t && t.detail && t.detail.stopped) || (t && t.error) || '')
      const tMoved = before && state.pos ? Math.hypot(state.pos.x - before.x, state.pos.z - before.z) : 0
      // W39-1 (w38-l3-fullrun slot-4@47.8m WATCHDOG:food, 10 489 lines): when surface(preferPillar:false) hits side water
      // at hp=5 and tunnel immediately aborts with "здоровья 5 из 20 — штрек брошен", do NOT continue-spin 500x/min!
      // Try preferPillar:true once (climbs straight up avoiding side water) and a 6-bl. goto away from water, else return false.
      if (!died && tMoved < 1 && /здоровья \d+ из 20|штрек брошен|хп \d+ —/.test(tWhy)) {
        if (!usePillar && !handPillarTried && typeof fillerCount === 'function' && fillerCount() >= 8) {
          handPillarTried = true
          log('подъём: вода сбоку и штрек отменён по хп — пробую вертикальный столб (preferPillar: true)')
          const rp = await act('surface', { timeoutSeconds: left(120), hand: !pick, preferPillar: true })
          if (died) return false
          if (rp && rp.detail && rp.detail.out) return true
          if (rp && rp.status !== 'interrupted' && from && state.pos && state.pos.y - from.y >= 0.75) continue
        }
        const dlen = Math.hypot(dx, dz)
        const [sx, sz] = dlen >= 0.5 ? [dx / dlen, dz / dlen] : [[1, 0], [0, 1], [-1, 0], [0, -1]][i % 4]
        await act('goto', { x: Math.round(state.pos.x + sx * 6), y: state.pos.y, z: Math.round(state.pos.z + sz * 6), range: 2, surface: false, timeoutSeconds: left(20) })
        if (died) return false
        const gMoved = before && state.pos ? Math.hypot(state.pos.x - before.x, state.pos.z - before.z) : 0
        if (gMoved >= 2) continue
        log(`подъём: вода сбоку, а штрек на малом хп отменён (${tWhy.slice(0, 80)}) — прерываю цикл`)
        return false
      }
      // Под озером штрек на этом уровне тоже упирается в воду над следующей клеткой (cl-b 14.10: десять кругов «подъём —
      // штрек» на месте, пауза этапа). Ниже на 3 и вбок на 16 — из-под воды, потом снова наверх.
      // W185 (w184-l3 s1@26m): if dig_down(stairs, direction: dir) ITSELF stops on water without descending,
      // do NOT poke tunnel(dir, 16) into the same water wall — drop away via dig_down(oppDir) / tunnel(down, 3) and tunnel(oppDir, 16)!
      if (!died && before && state.pos && tMoved < 2 && /вод/.test(tWhy)) {
        const yBeforeDrop = state.pos.y
        const dd = await act('dig_down', { mode: 'stairs', depth: 3, direction: dir, torchEvery: 0, timeoutSeconds: 60 })
        const ddWhy = String((dd && dd.detail && dd.detail.stopped) || (dd && dd.error) || '')
        let outDir = dir
        if (!died && state.pos && state.pos.y > yBeforeDrop - 2 && /вод/.test(ddWhy)) {
          const oppDir = ({ east: 'west', west: 'east', north: 'south', south: 'north' })[dir] || dir
          await act('dig_down', { mode: 'stairs', depth: 3, direction: oppDir, torchEvery: 0, timeoutSeconds: 60 })
          if (!died && state.pos && state.pos.y > yBeforeDrop - 2) {
            await act('tunnel', { direction: 'down', length: 3, torchEvery: 0, timeoutSeconds: 45 })
          }
          outDir = oppDir
        }
        if (!died) await act('tunnel', { direction: outDir, length: 16, torchEvery: 0, timeoutSeconds: 120 })
      }
      continue
    }
    // Столб и ступени не из чего (cl-c 14.10: 0 булыжника в пещере, «строить нечем» — 3 паузы этапов и простой;
    // W2-1: слот 4 с пустым рюкзаком и без кирки крутил surface 1045×): добыть породу или мягкие блоки рукой.
    if (/строить нечем|нечем строить/.test(why0) && fillerCount() < 8 && !blocksTried) {
      blocksTried = true
      const block = pick
        ? 'stone,deepslate,andesite,diorite,granite,tuff,dirt,grass_block,cobblestone,sandstone,netherrack'
        : 'dirt,grass_block,sand,red_sand,gravel,coarse_dirt,podzol,rooted_dirt,clay'
      await act('mine', { block, count: pick ? 12 : 4, radius: pick ? 8 : 12, dry: true, timeoutSeconds: pick ? 45 : 25 })
      if (fillerCount() >= 4) continue
    }
    // Над головой руда не по кирке (медь/железо деревянной; cl-f 14.10: «для copper_ore нужна кирка получше» — 18 мин на y 25):
    // шаг вбок штреком и снова наверх, по очереди во все стороны.
    // Над головой колонка песка/гравия (пустыня: 3–5 бл. песка над песчаником): подъём здесь её не прокопает — шаг вбок
    // штреком и снова наверх (cl-r 14.10: 100 мин под пустыней, голод до 0 и хп 1, все этапы «пустой заход»).
    // W185 (w184-l3 s4@43..44m): if bare-hand 2-bl. tunnel cannot clear the gravel column (>= 3 bl., e.g. hits stone),
    // try remaining directions and fall back to sideways goto(surface:false) 6 bl. within remaining budget!
    if (/сыплется в забой|колонка (?:gravel|sand)/i.test(why0) && i < tries - 1) {
      const gStart = state.pos ? { x: state.pos.x, y: state.pos.y, z: state.pos.z } : null
      const dirs = ['east', 'south', 'west', 'north']
      let gMoved = 0
      const firstLen = pick ? 6 : 2
      for (let k = 0; k < 4 && !died; k++) {
        const tBudget = left(pick ? 45 : 80)
        if (tBudget <= 0) break
        await act('tunnel', { direction: dirs[(i + k) % 4], length: k === 0 ? firstLen : (pick ? 6 : 4),
          torchEvery: 0, hand: !pick, timeoutSeconds: tBudget })
        if (died) return false
        gMoved = gStart && state.pos ? Math.hypot(state.pos.x - gStart.x, state.pos.z - gStart.z) : 0
        if (gMoved >= 3) break
        if (left(20) <= 0) break
      }
      if (!died && gStart && state.pos && gMoved < 3 && left(20) > 0) {
        const vecs = [[6, 0], [0, 6], [-6, 0], [0, -6]]
        for (let k = 0; k < 4 && !died; k++) {
          const gBudget = left(20)
          if (gBudget <= 0) break
          const [gx, gz] = vecs[(i + k) % 4]
          await act('goto', { x: Math.round(state.pos.x + gx), y: Math.round(state.pos.y), z: Math.round(state.pos.z + gz),
            range: 2, surface: false, timeoutSeconds: gBudget })
          if (died) return false
          gMoved = Math.hypot(state.pos.x - gStart.x, state.pos.z - gStart.z)
          if (gMoved >= 3) break
        }
      }
      if (gStart && gMoved < 2 && left(20) > 0) return false
      continue
    }
    if (/нужна кирка получше/.test(why0) && i < tries - 1) {
      // Мы уже выходим из шахты. Резерв на обратную дорогу блокировал обход руды при 36 ударах.
      // W166 (w165 s2@69m): if the first cardinal direction also hits unmineable ore (e.g. deepslate_redstone_ore),
      // try remaining cardinal directions until one actually moves >= 1 block instead of retrying the same blocked column.
      const dirs = ['east', 'south', 'west', 'north']
      for (let k = 0; k < 4 && !died; k++) {
        const beforeSide = state.pos && { ...state.pos }
        await act('tunnel', { direction: dirs[(i + k) % 4], length: 4, torchEvery: 0, hand: true, timeoutSeconds: left(40) })
        if (died) return false
        const sideMoved = beforeSide && state.pos ? Math.hypot(state.pos.x - beforeSide.x, state.pos.z - beforeSide.z) : 0
        if (sideMoved >= 1) break
      }
      continue
    }
    if (typeof isSurfaceZeroProgress === 'function' && typeof escapeSurfaceZeroProgress === 'function' && isSurfaceZeroProgress(r, from, state.pos)) {
      const origin = from || (state.pos && { ...state.pos })
      if (origin && typeof surfaceZeroSpot !== 'undefined') {
        surfaceZeroSpot = {
          x: origin.x, y: origin.y, z: origin.z,
          fillers: typeof fillerCount === 'function' ? fillerCount() : 0, hasPick: !!pick,
          headingIdx: surfaceZeroSpot ? (surfaceZeroSpot.headingIdx + 1) % SURFACE_LATERAL_DIRS.length : 0
        }
      }
      log(`подъём без вертикального прогресса — прерываю повторы: ${String(why0 || r.detail?.note || '').slice(0, 180)}`)
      return escapeSurfaceZeroProgress(origin, !!pick, left, blocksTried)
    }
    if (r.detail && /сыпуч|гравий|отойти/.test(String(r.detail.stopped || ''))) await walkAway(4, Math.PI / 2)
    else if (r.detail && /столб не встал|не смог шагнуть/.test(String(r.detail.stopped || '')) && state.pos) {
      const [dx, dz] = [[1, 0], [0, 1], [-1, 0], [0, -1]][i % 4]
      await act('goto', { x: state.pos.x + dx * 10, y: state.pos.y, z: state.pos.z + dz * 10, range: 3, timeoutSeconds: 30, surface: false })
    }
    else if (r.detail && r.detail.stopped && from && state.pos &&
      Math.hypot(state.pos.x - from.x, state.pos.y - from.y, state.pos.z - from.z) < 1) {
      log(`подъём без прогресса — повтор не поможет: ${String(r.detail.stopped).slice(0, 180)}`)
      return false
    }
    if (from && state.pos && Math.hypot(state.pos.x - from.x, state.pos.y - from.y, state.pos.z - from.z) < 1) stalled++
    else stalled = 0
    if (stalled >= 2) { log('подъём и обход дважды без движения — прекращаю тратить сытость'); return false }
  }
  await sense()
  if (sit.surface && typeof surfaceZeroSpot !== 'undefined') surfaceZeroSpot = null
  return !!sit.surface
}

export { descend, toSurface }
export { isSurfaceZeroProgress, resetSurfaceStallState }

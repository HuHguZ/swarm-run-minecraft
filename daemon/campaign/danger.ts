'use strict'
// Угрозы: аварийный отход автопилота, ответ на угрозу, бой или уход, вода и мобы на пути.
import { call, sleep } from './rpc'
import { state, sit, refugeSeenAt, lastRefuge, died, fighting, dangerZone, setDangerZone, setFighting, setLastRefuge,
  setRefugeSeenAt, strategyInterrupted } from './state'
import { log } from './log'
import { have, y, dim, RAW, FOOD, goldOn } from './queries'
import { acceptResult, sense, nearWalkers } from './observe'
import { act } from './act'
import { closedShelter } from './guards'
import { walkAway, awayFrom } from './travel'
import { eatTo, ensurePick } from './kit'
import { toSurface } from './underground'
import { goldUp } from './nether-trip'
import * as gameClock from '../src/game-clock'
const refugeRunning = () => state.busy === 'refuge' || refugeSeenAt > 0
async function awaitRefuge (why = '') {
  log(`идёт аварийный отход автопилота${why ? ` (${why})` : ''} — жду его конца, своё не зову`)
  for (let i = 0; i < 1200 && !died; i++) {
    if (state.busy !== 'refuge' && !(refugeSeenAt && i < 4)) break
    await sleep(500)
    try { acceptResult(await call('status')) } catch { break }
  }
  setRefugeSeenAt(0)
  const e = lastRefuge
  setLastRefuge(null)
  log(`отход кончился${e ? `: ${e.how || '?'}${e.code ? ' ' + e.code : ''}, хп ${e.hp0 ?? '?'} → ${e.hp ?? '?'}${e.healed ? ' (вылечился)' : ''}, ${e.seconds ?? '?'} с` : ''}; хп ${Math.round(state.health ?? 0)}`)
  return e
}
async function afterRefuge (noBox = false, cornered = false) {
  if (died) return
  await sense()
  if (!sit.foes || died) return
  const was = fighting
  setFighting(true)
  try {
    const first = (sit.fight && sit.fight.first) || sit.first || {}
    if (process.env.ND_CREEPER_DODGE !== '0' && ((sit.fight && sit.fight.order) || []).some(o => o && o.name === 'creeper' && o.dist <= 8)) {
      log('после отхода рядом крипер — в коробку и пересидеть, а не бегом к той же работе')
      await act('refuge', { minHp: 20, maxSeconds: 60, why: 'крипер рядом после уклона' })
      return
    }
    const unarmoredPiglin = dim() === 'the_nether' && (typeof goldOn === 'function' ? !goldOn() : false) && first.name === 'piglin'
    const noFight = first.name === 'drowned' || first.name === 'witch' || unarmoredPiglin || ((sit.fight && sit.fight.order) || []).some(o => o && o.name === 'drowned' && o.dist <= 10)
    if (sit.foes <= 2 && sit.armed && !sit.inWater && !first.swelling && !noFight && (state.health ?? 0) >= 10 && sit.verdict !== 'уходить') {
      log(`после отхода рядом ${sit.foes} — дерусь`)
      await fightOrLeave({ timeoutSeconds: 30, retreatAtHealth: 7 })
    } else {
      log(`после отхода рядом ${sit.foes} — не дерусь, ухожу`)
      // W30 (w29-l3-fullrun slot-2@56.1m): when refuge just returned CORNERED (or hp<=8 with >=2 foes) in Overworld
      // with a pickaxe, dig a 2-deep sealed pit under feet BEFORE fleeing into a surrounding pack of 5 zombies!
      if ((cornered || ((state.health ?? 20) <= 8 && sit.foes >= 2)) && dim() === 'overworld' && !sit.inWater && first.name !== 'witch' && have(/_pickaxe$/) > 0) {
        log(`после отхода ${cornered ? 'CORNERED' : `хп ${Math.round(state.health ?? 0)}`} при врагах (${sit.foes}) — копаю нору под ноги вместо бегства в толпу`)
        const sh = await act('shelter', { mode: 'enter', depth: 2 })
        if (died) return
        if (typeof closedShelter === 'function' ? closedShelter(sh) : !!(sh && sh.detail && sh.detail.sealed)) {
          if (typeof markSealedBurrow === 'function') markSealedBurrow()
          return
        }
      }
      // W27 (w26-l3-fullrun slot-1@110m): if refuge just returned NO_BLOCKS (no pickaxe to break out of deepslate)
      // or a witch is throwing splash potions, do NOT re-enter boxAndDown -> NO_BLOCKS loop; flee out of range!
      const canBoxDown = !noBox && first.name !== 'witch' && have(/_pickaxe$/) > 0
      if (!sit.surface && canBoxDown && process.env.ND_CROWD_REFUGE !== '0' && await boxAndDown(`после отхода рядом ${sit.foes} — коробка и вниз`)) return
      await act('flee', { timeoutSeconds: 20 })
      if (!died && (have(FOOD) || have(RAW)) && (state.food ?? 20) < 20 && (state.health ?? 20) <= 14) await act('eat')
    }
  } finally { setFighting(was) }
}
async function refugeRun (why, { minHp = 16, maxSeconds = 120, untilDawn = false, force = false, stayIn = false } = {}) {
  if ((state.health ?? 0) >= minHp && !sit.foes && !force) return null
  if (sit.inLava) return null
  // W31 (w30-l3-fullrun slot-2@103m): calm healing refuge with 0 pickaxes AND 0 food (hunger < 18 so regen cannot tick)
  // returns NO_FOOD immediately while leaving the bot sealed inside a 3-deep hole under a stone/deepslate plug.
  if (dim() === 'overworld' && !sit.foes && !force && !untilDawn && !stayIn &&
      typeof have === 'function' && have(/_pickaxe$/) === 0 && (state.food ?? 20) < 18 && !have(FOOD) && !have(RAW)) {
    return null
  }
  const was = fighting
  setFighting(true)
  let r
  try { r = await act('refuge', { minHp, maxSeconds, why, ...(untilDawn ? { untilDawn: true } : {}), ...(stayIn ? { stayIn: true } : {}) }) } finally { setFighting(was) }
  const d = (r && r.detail) || {}
  if (d.how) log(`отход: ${d.note || d.how}${d.code && d.code !== 'OK' ? ` [${d.code}]` : ''}`)
  const sealedRefuge = !!(d.box && d.box.sealed === true) || ((d.how === 'box' || d.how === 'коробка') && d.box?.sealed !== false)
  if (stayIn && d.stayed && sealedRefuge) markSealedBurrow()
  if (await tunnelAway(d.code, d)) return r
  if (stayIn && d.stayed && sealedRefuge && (d.hp ?? state.health ?? 20) <= 8) {
    if (typeof markDanger === 'function') markDanger(why || 'мало хп у врага')
    // W31 (w30-l3-fullrun slot-3@20.7m): daytime NO_FOOD box returns in 2s while a Skeleton is still outside,
    // causing food/surface to break the roof straight back into arrows. Wait 12s sealed so daytime undead burn in sun.
    if (dim() === 'overworld' && sit.night === false && !died && (sit.foes ?? 0) > 0) {
      log(`в закрытой коробке днём (хп ${Math.round(d.hp ?? state.health ?? 0)}, врагов ${sit.foes}) — пережидаю 12 с, пока враг сгорит на солнце или уйдёт`)
      const w = await act('wait', { seconds: 12 })
      if (w && (w.status === 'interrupted' || w.code === 'TACTICAL') && typeof resetSealedBurrow === 'function') {
        resetSealedBurrow()
      }
    }
    return r
  }
  await afterRefuge(d.code === 'NO_BLOCKS', d.code === 'CORNERED')
  return r
}

let boxingDown = false
let lastSealedBurrowAt = -Infinity
let lastSealedBurrowPos = null
function markSealedBurrow () {
  lastSealedBurrowAt = gameClock.now()
  lastSealedBurrowPos = state.pos ? { x: state.pos.x, y: state.pos.y, z: state.pos.z } : null
}
function resetSealedBurrow () {
  lastSealedBurrowAt = -Infinity
  lastSealedBurrowPos = null
}
function inSealedBurrow (maxAgeMs = 45000) {
  if (sit.work && sit.work.sealed === true) return true
  if (sit.surface === true) return false
  if (!(lastSealedBurrowAt > 0) || gameClock.now() - lastSealedBurrowAt >= maxAgeMs) return false
  if (!state.pos || !lastSealedBurrowPos) return false
  return Math.hypot(state.pos.x - lastSealedBurrowPos.x, state.pos.y - lastSealedBurrowPos.y, state.pos.z - lastSealedBurrowPos.z) <= 3
}
async function boxAndDown (why) {
  if (boxingDown || died) return false
  boxingDown = true
  const was = fighting
  setFighting(true)
  try {
    const r = await act('refuge', { minHp: 20, maxSeconds: 60, stayIn: true, why })
    if (died || !(r && r.detail && r.detail.stayed)) { await sense(); return false }
    // W15-1b: в Аду тело уже в закрытой коробке 4/4 с крышей при хп >= 16 (wave14-goal слот 2: shelter depth:3
    // пробил 1-блочную корку Y=45→33, -8 HP, ПОТОЛОК ОТКРЫТ и бегство к хоглину) — остаёмся в коробке!
    const sealedBox = !!(r.detail.box && r.detail.box.sealed === true && (r.detail.box.walls ?? 0) >= 4 && r.detail.box.roof === true)
    const safeHp = (r.detail.hp ?? state.health ?? 0) >= 16
    if (dim() === 'the_nether' && (sealedBox || r.detail.healed === true) && safeHp) {
      markSealedBurrow()
      log('в Аду закрылся в коробке 4/4 с крышей — вниз сквозь неизвестную корку не копаю')
      return true
    }
    // W19 (w18-l2-ow slot-4): при критическом хп (<=6) в уже закрытом кармане/коробке не вскрывать пол
    // через shelter depth=3 (открывает потолок прямо под мобов на hp3).
    const hpAfterRefuge = r.detail.hp ?? state.health ?? 0
    if (hpAfterRefuge <= 6 && (r.detail.how === 'pocket' || sealedBox)) {
      markSealedBurrow()
      log(`в закрытом кармане/коробке при критическом хп (${Math.round(hpAfterRefuge)}) — пол под собой не вскрываю`)
      return true
    }
    if (!have(/_pickaxe$/)) await ensurePick()
    const h = await act('shelter', { mode: 'enter', depth: 3 })
    if (died) return true
    if (closedShelter(h)) { markSealedBurrow(); log('коробка → нора из неё: дальше работаю снизу'); return true }
    // Обновляем sense() до возврата, чтобы не логировать устаревшее «хп 20» после падения в пещеру.
    await sense()
    log('из коробки вниз не вышло')
    return false
  } finally { setFighting(was); boxingDown = false }
}

let tunnelingAway = false
async function tunnelAway (code, detail: any = null) {
  if (process.env.ND_CROWD_REFUGE === '0' || code !== 'NO_FOOD' || died || tunnelingAway) return false
  tunnelingAway = true
  try { return await tunnelAwayBody(detail) } finally { tunnelingAway = false }
}
async function tunnelAwayBody (detail: any = null) {
  await sense()
  if (sit.surface || dim() !== 'overworld' || sit.inWater || sit.inLava || (!sit.foes && (await nearWalkers(12)) < 1)) return false
  const hp = state.health ?? 20
  const pos = state.pos
  const foeList = [
    ...((sit.fight && Array.isArray(sit.fight.order)) ? sit.fight.order : []),
    ...(sit.first ? [sit.first] : []),
    ...(sit.heardFoe ? [sit.heardFoe] : [])
  ]
  const blocked = new Set<string>()
  let sumDx = 0
  let sumDz = 0
  let bearingCount = 0
  for (const f of foeList) {
    if (!f || typeof f !== 'object') continue
    const fp = f.pos || (Number.isFinite(f.x) && Number.isFinite(f.z) ? f : null)
    const dx = Number.isFinite(f.dx) ? f.dx : (fp && pos && Number.isFinite(pos.x) ? fp.x - pos.x : NaN)
    const dz = Number.isFinite(f.dz) ? f.dz : (fp && pos && Number.isFinite(pos.z) ? fp.z - pos.z : NaN)
    if (!Number.isFinite(dx) || !Number.isFinite(dz) || (Math.abs(dx) < 0.01 && Math.abs(dz) < 0.01)) continue
    bearingCount++
    sumDx += dx
    sumDz += dz
    if (Math.abs(dx) >= Math.abs(dz) * 0.5) blocked.add(dx > 0 ? 'east' : 'west')
    if (Math.abs(dz) >= Math.abs(dx) * 0.5) blocked.add(dz > 0 ? 'south' : 'north')
  }
  const vecs: Record<string, [number, number]> = { north: [0, -1], east: [1, 0], south: [0, 1], west: [-1, 0] }
  const safeDirs = ['north', 'east', 'south', 'west'].filter(d => !blocked.has(d))
  if (bearingCount > 0) {
    safeDirs.sort((a, b) => (vecs[a][0] * sumDx + vecs[a][1] * sumDz) - (vecs[b][0] * sumDx + vecs[b][1] * sumDz))
  }
  // Закрыт в своей коробке/кармане под землёй при хп ≤ 10 без еды и с врагами рядом (wave5-ab слот 2: коробка NO_FOOD hp7,
  // tunnel в 4 стороны проломил стену прямо к зомби → hp1 → смерть): не ломаем стены коробки к врагу!
  // W24 (w23-l3-fullrun slot-4): если в refuge потеряли хп (коробка не герметична) или shelter прерван TACTICAL —
  // НЕ вставать в wait(8) под стрелами скелета!
  const refugeTookHit = detail && Number.isFinite(detail.hp0) && Number.isFinite(detail.hp) && detail.hp < detail.hp0 - 1
  const sealedLowHp = hp <= 10 && !!detail?.stayed && !refugeTookHit
  const boxShell = detail?.how === 'box' || detail?.how === 'коробка' || detail?.box?.sealed === true
  if (sealedLowHp && (boxShell || !bearingCount || !safeDirs.length)) {
    log(`закрыт под землёй (хп ${Math.round(hp)}, еды нет, враги рядом) — стены коробки к врагу не ломаю: углубляюсь вниз или пережидаю`)
    const sh = await act('shelter', { mode: 'enter', depth: 2 })
    if (died) return true
    if (sh && (sh.status === 'interrupted' || sh.code === 'TACTICAL')) {
      if (typeof resetSealedBurrow === 'function') resetSealedBurrow()
      return false
    }
    if (!(sh && sh.detail && sh.detail.sealed) && !sit.inWater) {
      if (!boxShell) {
        if (typeof resetSealedBurrow === 'function') resetSealedBurrow()
        return false
      }
      await sense()
      if (died || (state.health ?? 20) < hp) return false
      await act('wait', { seconds: 8 })
    }
    return true
  }
  const dirs = safeDirs.length ? safeDirs : ['north', 'east', 'south', 'west']
  log(`под землёй, лечиться нечем, враги рядом — штрек прочь в породу (${dirs.join(',')})`)
  for (const dir of dirs) {
    const t = await act('tunnel', { direction: dir, length: 10, torchEvery: 0, timeoutSeconds: 60 })
    if (died) return true
    // W133/s11: act мог сам отступить и поставить новую коробку за 56 блоков.
    // Следующее направление рассчитано ещё для прежнего укрытия.
    if (t.mobAnswered || (state.health ?? hp) < hp ||
        (pos && state.pos && Math.hypot(state.pos.x - pos.x, state.pos.y - pos.y, state.pos.z - pos.z) >= 5)) return true
    if (((t.detail && t.detail.walked) || 0) >= 5) return true
    if (t.status === 'interrupted' || t.code === 'TACTICAL') {
      if (sealedLowHp && !sit.inWater) await act('wait', { seconds: 8 })
      return sealedLowHp
    }
  }
  if (sealedLowHp && !sit.inWater) { await act('wait', { seconds: 8 }); return true }
  return false
}

const ENV_DAMAGE = new Set(['starve', 'fall', 'in_wall', 'on_fire', 'in_fire', 'lava', 'hot_floor', 'campfire', 'drown', 'dry_out',
  'freeze', 'cactus', 'sweet_berry_bush', 'cramming', 'fly_into_wall', 'stalagmite', 'falling_block', 'falling_anvil',
  'falling_stalactite', 'out_of_world', 'outside_border', 'generic', 'generic_kill', 'lightning_bolt', 'ender_pearl', 'magic',
  'wither', 'dragon_breath', 'bad_respawn_point'])
function hurtCause (r) {
  const evs = [...(r.by && r.by.type === 'damage' ? [r.by] : []), ...(r.events || []).filter(e => e.type === 'damage')]
  const causes = evs.map(e => e.cause || 'unknown')
  return causes.find(c => !ENV_DAMAGE.has(c)) || causes[0] || 'unknown'
}
function hurtSource (r) {
  const evs = [...(r.by && r.by.type === 'damage' ? [r.by] : []), ...(r.events || []).filter(e => e.type === 'damage')]
  return (evs.reverse().find(e => e.source) || {}).source || null
}

function inlandWaterOrigin (o, at) {
  if (!at || o.detail?.fair !== true) return null
  const wet = (Array.isArray(o.detail?.blocks) ? o.detail.blocks : []).find(b => b?.name === 'water' && !b.remembered)
  const points = (Array.isArray(wet?.seen) && wet.seen.length ? wet.seen : [wet?.nearest])
    .filter(p => p && Number.isFinite(p.x) && Number.isFinite(p.z))
  if (!points.length) return null
  const origin = { x: points.reduce((n, p) => n + p.x, 0) / points.length,
    z: points.reduce((n, p) => n + p.z, 0) / points.length }
  // A symmetric pool does not identify a landward direction. Do not invent one.
  return Math.hypot(origin.x - at.x, origin.z - at.z) >= 0.5 ? origin : null
}
async function awayFromWater (dist = 20, visibleOnly = false) {
  const shore = process.env.ND_DIG_PLUG_WATER === '1' && process.env.ND_DIG_PLUG_WATER_SHORE !== '0'
  if (shore) {
    await sense()
    if (died || strategyInterrupted) return null
    if (!sit.surface && dim() === 'overworld' && !(await toSurface(2))) return null
    if (died || strategyInterrupted) return null
  }
  const o = await act('observe', { radius: 16, ...(shore ? { fair: true } : {}) })
  const wet = (Array.isArray(o.detail && o.detail.blocks) ? o.detail.blocks : []).find(b => b && b.name === 'water')
  if (died || (shore && strategyInterrupted)) return
  const origin = shore ? inlandWaterOrigin(o, state.pos) : wet?.nearest || null
  if (visibleOnly && !origin) return null
  try { return await awayFrom(origin, dist) } catch (e) { log(`от воды не ушёл: ${e.message}`); return null }
}
function markDanger (why) {
  if (state.pos) setDangerZone({ x: state.pos.x, z: state.pos.z, until: gameClock.now() + 300000, why })
}
function awayFromDanger () {
  if (!dangerZone || gameClock.now() >= dangerZone.until || !state.pos) return null
  const dx = state.pos.x - dangerZone.x, dz = state.pos.z - dangerZone.z
  if (Math.hypot(dx, dz) > 64) return null
  if (Math.abs(dx) < 1 && Math.abs(dz) < 1) return null
  return Math.abs(dx) >= Math.abs(dz) ? (dx > 0 ? 'east' : 'west') : (dz > 0 ? 'south' : 'north')
}
async function answerThreat (cause = 'unknown', source = null) {
  await sense()
  if (process.env.ND_OW_ENV_RESCUE === '1' && dim() === 'overworld' && cause === 'freeze') {
    // LivingEntity.aiStep (1.21.11): fully frozen loses 1 HP per 40 ticks.
    // Pay for breaking the visible snow before a long wait; leave one pulse in reserve.
    const seconds = Math.max(0.1, Math.min(6, ((state.health ?? 20) - 1) * 2))
    log(`замерзаю: вместо ожидания убираю видимый рыхлый снег, бюджет ${seconds} с`)
    const was = fighting
    setFighting(true)
    try { await act('mine', { block: 'powder_snow', count: 2, radius: 3, fair: true, collect: false, timeoutSeconds: seconds }) }
    finally { setFighting(was) }
    return
  }
  if (process.env.ND_OW_DEATH_WATER === '1' && dim() === 'overworld' && sit.inWater && cause === 'drown') { await leaveWater(); return }
  if (sit.buried || cause === 'in_wall' && process.env.ND_OW_BURIAL_STEP === '1' && dim() === 'overworld') { await waitDugOut(); return }
  if (sit.inLava || sit.onFire) {
    await act('escape_fire')
    await sense()
    if (sit.inLava) await act('escape_fire')
    return
  }
  const first = (sit.fight && sit.fight.first) || sit.first || {}
  // W27 (w26-l3-fullrun slot-1@110m): Witch poison / instant-damage potions emit cause='magic', which is in ENV_DAMAGE.
  // When a witch is the source or actively threatening in sight, do NOT discard it as passive environment damage!
  const witchMagic = cause === 'magic' && (source === 'witch' || (sit.foes > 0 && (first.name === 'witch' ||
    ((sit.fight && Array.isArray(sit.fight.order)) ? sit.fight.order.some(o => o && o.name === 'witch') : false))))
  if (ENV_DAMAGE.has(cause) && !witchMagic) {
    if (cause === 'starve') {
      if (have(FOOD) || have(RAW)) await act('eat')
      else log('урон от голода, еды нет — нора не лечит, нужна еда')
      return
    }
    if (cause === 'drown' && sit.inWater) {
      // W16-3a (Slot 1): под потолком пещеры даже на y>=55 (!sit.surface) — немедленно leaveWater, без goto surface:strict.
      if (dim() === 'overworld' && (y() < 55 || !sit.surface)) { await leaveWater(); return }
      const sr = await act('surface', { targetY: y() + 2, timeoutSeconds: 20, preferPillar: false })
      await sense()
      if (sit.inWater && !died) {
        const dry = parseDryLedge(sr)
        if (dry) {
          log(`тону в воде: surface указал сухое место ${dry.x},${dry.y},${dry.z} — иду туда (goto surface:false)`)
          await act('goto', { x: dry.x, y: dry.y, z: dry.z, range: 1, surface: false, timeoutSeconds: 25 })
        }
      }
      return
    }
    // Магма под ногами жжёт каждые полсекунды; под водой над ней столб пузырей тянет вниз (cl-w 14.10: «floor was lava», хп 17 → 0,
    // а этап звал штрек, руду и гравий): сойти с неё — из воды на берег, на суше — отбежать.
    if (cause === 'hot_floor') {
      if (sit.inWater) await leaveWater()
      else await act('flee', { timeoutSeconds: 6 })
      return
    }
    log(`урон «${cause}» — не нападение, нору не копаю`)
    return
  }
  const drowned = source === 'drowned' || first.name === 'drowned'
  if (drowned) markDanger('утопленник')
  if (drowned && sit.inWater) {
    log('бьёт утопленник, я в воде — в воде не дерусь, на сушу')
    if (!(await leaveWater()) && !died) await refugeRun('утопленник, я в воде')
    return
  }
  if (drowned && !sit.foes && await waterNear(6)) {
    log('бьёт невидимый утопленник у воды — ухожу на сушу подальше от воды')
    await awayFromWater(24)
    return
  }
  if (process.env.ND_REFUGE_SHORE !== '0' && drowned && !sit.inWater) {
    log('утопленник рядом, я на суше — не дерусь, ухожу от воды')
    if ((state.health ?? 20) < 12) await refugeRun('утопленник, хп мало')
    else await awayFromWater(24)
    return
  }
  if (!sit.foes) {
    if (sit.inWater || dim() === 'the_end') return
    if ((state.health ?? 20) < 16) await refugeRun(`бьёт невидимый (${cause}${source ? ' ' + source : ''})`)
    else log(`бьёт невидимый (${cause}${source ? ' ' + source : ''}), хп ${Math.round(state.health ?? 0)} — дальше дело`)
    return
  }
  if (first.swelling) { await act('flee', { timeoutSeconds: 15 }); return }
  // W16-3b (Slot 3), W26 (slot-3@23.6m), W27 (slot-1@110m Witch & slot-2@43m Skeleton):
  // при критически малом хп (<= 8) и врагах рядом:
  // 1) если уже закрыт в герметичной коробке/норе (inSealedBurrow), НЕ вылезать наружу;
  // 2) против ведьмы (зелья пробивают щит и броню; без кирки коробка даёт NO_BLOCKS) — немедленно рвать дистанцию (>12 бл.) и есть;
  // 3) против стрелка без щита (скелет на склоне, где 4-стенная коробка не встаёт и refuge падает в бегство) — при наличии кирки
  //    сначала уйти в 2-блочную закрытую нору под ноги (shelter enter depth:2), а при неудаче — refuge(stayIn).
  const shield = have('shield') > 0 || /shield/.test(JSON.stringify(state.offHand || ''))
  if (sit.foes > 0 && (state.health ?? 20) <= 8 && !sit.inWater && !died) {
    if (inSealedBurrow() || (sit.work && sit.work.sealed === true)) {
      log(`критически мало хп (${Math.round(state.health ?? 0)}) при врагах (${sit.foes}), но уже закрыт в укрытии — не вылезаю наружу`)
      const w = await act('wait', { seconds: 6 })
      if (w && (w.status === 'interrupted' || w.code === 'TACTICAL') && typeof resetSealedBurrow === 'function') {
        resetSealedBurrow()
      }
      return
    }
    if (first.name === 'witch') {
      log(`критически мало хп (${Math.round(state.health ?? 0)}) против ведьмы — рву дистанцию вне броска зелий`)
      await act('flee', { timeoutSeconds: 20 })
      if (!died && (have(FOOD) || have(RAW)) && (state.food ?? 20) < 20) await act('eat')
      return
    }
    const fightOrder = (sit.fight && Array.isArray(sit.fight.order)) ? sit.fight.order : []
    const rangedFoe = (first.ranged && first.name !== 'witch') ? first : fightOrder.find(o => o && o.ranged && o.name !== 'witch')
    // W32 (w31-l3-fullrun slot-3@35.3m): only dig shelter depth:2 when pickaxe has >=4 swings left (not broken/bare-handed on tuff);
    // otherwise seal a box on the spot immediately before arrows kill us at hp<=8!
    const hasDigPick = have(/_pickaxe$/) > 0 && (sit.pickLeft == null || sit.pickLeft >= 4)
    if (rangedFoe && !shield && dim() === 'overworld' && hasDigPick) {
      log(`критически мало хп (${Math.round(state.health ?? 0)}) против стрелка (${rangedFoe.name}) без щита — в нору под ноги`)
      const sh = await act('shelter', { mode: 'enter', depth: 2 })
      if (died) return
      if (closedShelter(sh)) { markSealedBurrow(); return }
    }
    const hasBoxBlocks = have(/^(cobblestone|cobbled_deepslate|stone|dirt|tuff|andesite|diorite|granite|netherrack|blackstone|sandstone)$|_planks$/) >= 8
    if (rangedFoe && !shield && dim() === 'overworld' && !hasDigPick && hasBoxBlocks) {
      log(`критически мало хп (${Math.round(state.health ?? 0)}) против стрелка (${rangedFoe.name}) без кирки — закрываюсь коробкой на месте`)
      const bx = await act('shelter', { mode: 'box' })
      if (died) return
      if (closedShelter(bx)) { markSealedBurrow(); return }
    }
    log(`критически мало хп (${Math.round(state.health ?? 0)}) при врагах (${sit.foes}) — немедленно укрываюсь/ухожу`)
    const noFood = !have(FOOD) && !have(RAW)
    // W30 (w29-l3-fullrun slot-3@31m): at hp<=8 surrounded by >=3 foes (or >=2 in Nether, e.g. 6 Piglins),
    // stay inside the healing box (stayIn:true) instead of breaking out on foot into the pack!
    const staySurrounded = noFood || sit.foes >= 3 || (dim() === 'the_nether' && sit.foes >= 2)
    const r = await refugeRun(`мало хп (${Math.round(state.health ?? 0)}), врагов ${sit.foes}`, { minHp: 16, maxSeconds: 60, stayIn: staySurrounded })
    if (!r && !died) await act('flee', { timeoutSeconds: 15 })
    return
  }
  if (process.env.ND_CROWD_REFUGE !== '0') {
    const seen = ((sit.fight && sit.fight.order) || []).filter(f => f && f.dist <= 10 && !f.ranged).length
    const walkers = sit.surface ? seen : Math.max(seen, await nearWalkers(10))
    if (walkers >= 3) {
      if (!sit.surface && await boxAndDown(`толпа: ${walkers} ходячих ближе 10 бл. — коробка и вниз из неё`)) return
      await refugeRun(`толпа: ${walkers} ходячих ближе 10 бл.`, { minHp: 20 }); return
    }
  }
  // Иссушитель/брут в Аду — не открытый бой: удар 9 (брут) / 4.8 + иссушение, наш меч 6 — проигрыш с 11 хп (s1c-F-2 06.10:
  // «fight» с иссушителем на 11 хп — смерть). В толщу: в замкнутой норе его рамка удара (раздута только вширь) не достаёт.
  // S1e (проверка S1d (в)): не «брут — всегда в толщу», а цена: ожидаемый урон боя (assess.plan: его удар после нашей брони × время
  // убийства; брут 13 = 7 + золотой топор, javap S4d; иссушитель + иссушение ~4) против запаса хп 6. Полный брут в железе — ~19 урона
  // (s1d-G22-5: LastStand с 20 хп — смерть) → в толщу; добитый брут или иссушитель на полном хп — бой.
  // W32 (w31-l25-ne-run slot-2@0.6m): in the Nether without gold armor, fighting a Piglin aggroes every Piglin within 16 bl.
  // and kills an unarmored bot in 2 hits (fight:DIED right after ne_gold_first:TACTICAL). Burrow/seal instead of open fight!
  const unarmoredNetherPiglin = dim() === 'the_nether' &&
    (typeof goldOn === 'function' ? !goldOn() : false) &&
    (first.name === 'piglin' || ((sit.fight && Array.isArray(sit.fight.order)) ? sit.fight.order.some(o => o && o.name === 'piglin' && (o.dist ?? 99) <= 16) : false))
  if (unarmoredNetherPiglin && !died) {
    log(`пиглины в Аду без золотой брони (хп ${Math.round(state.health ?? 0)}, врагов ${sit.foes}) — не дерусь, ухожу в толщу`)
    const b = await act('ne_burrow', { why: 'пиглин без золотой брони: в толщу' })
    if (died) return
    if (!b || b.status !== 'done' || b.detail?.sealed === false) {
      await refugeRun('пиглин без золотой брони', { minHp: 16, maxSeconds: 60, stayIn: true })
    } else if (b.detail?.sealed === true) {
      markSealedBurrow()
      if (have('gold_nugget') + 9 * have('gold_ingot') + 81 * have('gold_block') >= 36) await goldUp()
    }
    return
  }
  const expectDmg = (Number.isFinite(sit.fight?.expectedDamage) ? sit.fight.expectedDamage : first.name === 'piglin_brute' ? 19 : 8) + (first.name === 'wither_skeleton' ? 4 : 0)
  if (dim() === 'the_nether' && /^(wither_skeleton|piglin_brute)$/.test(String(first.name || '')) && expectDmg >= (state.health ?? 20) - 6 && !died) {
    log(`${first.name} в Аду, хп ${Math.round(state.health ?? 0)}, ожидаю ~${Math.round(expectDmg)} урона в бою — в толщу, не открытый бой`)
    await act('ne_burrow', { why: `${first.name}: в толщу` })
    return
  }
  if (first.ranged && first.name !== 'witch' && shield && sit.armed && (state.health ?? 20) >= 5) {
    const f = await fightOrLeave({ timeoutSeconds: 45, retreatAtHealth: 4, shield: 'always' })
    return f
  }
  // W24 (w23-l2-ow slot-4): подземный лучник (скелет) без щита — бегство в открытой пещере ловит стрелы в спину;
  // вплотную (<=5 бл., хп >=12, с мечом) — добить, иначе сразу укрытие (refugeRun), чтобы разорвать линию огня.
  if (first.ranged && !shield && !sit.surface && !sit.inWater && dim() === 'overworld') {
    if (sit.armed && (state.health ?? 20) >= 12 && (first.dist ?? 99) <= 5 && sit.verdict !== 'уходить') {
      const f = await fightOrLeave({ timeoutSeconds: 30, retreatAtHealth: 8 })
      return f
    }
    await refugeRun(`лучник (${first.name || 'ranged'}) под землёй без щита`, { minHp: 16, maxSeconds: 60 })
    return
  }
  if (sit.armed && (state.health ?? 20) >= 10 && sit.verdict !== 'уходить') {
    const f = await fightOrLeave({ timeoutSeconds: 45, retreatAtHealth: 7 })
    if (f && f.detail && (f.detail.kills || f.detail.killed)) log(`отбился: ${JSON.stringify(f.detail.kills || f.detail.killed)}`)
    if (process.env.ND_CROWD_REFUGE !== '0' && !died) {
      const chain = process.env.ND_CROWD_CHAIN !== '0' ? 3 : 1
      for (let k = 0; k < chain && !died; k++) {
        await sense()
        const left = ((sit.fight && sit.fight.order) || []).filter(o => o && o.dist <= (chain > 1 ? 12 : 10))
        const hidden = sit.surface ? 0 : await nearWalkers(10)
        const hp = state.health ?? 20
        if (!left.length) {
          if (hidden >= 2 || (hidden >= 1 && hp < 16)) await refugeRun(`после боя рядом ещё ${hidden} (из-за угла)`, { minHp: 20 })
          break
        }
        const walk = Math.max(left.filter(o => !o.ranged).length, hidden)
        if (walk >= 2 || (walk >= 1 && left.length >= 2 && hp < 16)) { await refugeRun(`после боя рядом ещё ${left.length}`, { minHp: 20 }); break }
        if (chain === 1) break
        if (sit.armed && hp >= 12 && !left.some(o => o.name === 'drowned' || o.swelling)) {
          log(`после боя рядом ещё ${left[0].name} — и его`)
          const f2 = await fightOrLeave({ timeoutSeconds: 30, retreatAtHealth: 7 })
          if (!(f2 && f2.detail && (f2.detail.kills || f2.detail.killed))) break
        } else { await refugeRun(`после боя рядом ${left[0].name}, хп ${Math.round(hp)}`, { minHp: 20 }); break }
      }
    }
    return
  }
  if ((state.health ?? 20) < 16) { await refugeRun(`враги ${sit.foes}, хп ${Math.round(state.health ?? 0)}`); return }
  if (process.env.ND_CROWD_REFUGE !== '0' && sit.verdict === 'уходить') { await refugeRun(`враги ${sit.foes} не по силам`, { minHp: 20 }); return }
  const f = await act('flee', { timeoutSeconds: 40 })
  if (f.detail && f.detail.cornered && sit.armed) await act('fight', { timeoutSeconds: 40, retreatAtHealth: 4 })
}

const FIGHT_REFUSED = /размена|сытость не позволяет|запаса еды|нечем восстановить|не переживу|опасность под ногами|бросил бой/
async function fightOrLeave (params) {
  if ((state.food ?? 20) < 18 && have(FOOD)) {
    if ((state.health ?? 20) < 8) { await refugeRun(`сытость ${state.food ?? '?'} — бой не примут, хп ${Math.round(state.health ?? 0)}`); return null }
    await eatTo(18)
  }
  if (died) return null
  const f = await act('fight', params)
  const d = (f && f.detail) || {}
  const refused = f && f.status === 'done' && !(d.swings > 0) && !(d.kills && d.kills.length) && FIGHT_REFUSED.test(String(d.stopped || ''))
  if (!refused || died) return f
  log(`бой не принят (${String(d.stopped).slice(0, 60)}) — ухожу, а не стою`)
  if ((state.health ?? 20) < 16) await refugeRun('бой не принят')
  else await act('flee', { timeoutSeconds: 20 })
  return f
}

function parseDryLedge (r: any): { x: number; y: number; z: number } | null {
  const d = (r && r.detail) || {}
  if (d.dryAt && Number.isFinite(d.dryAt.x) && Number.isFinite(d.dryAt.y) && Number.isFinite(d.dryAt.z)) {
    return { x: Math.round(d.dryAt.x), y: Math.round(d.dryAt.y), z: Math.round(d.dryAt.z) }
  }
  const text = `${String(d.note || '')} ${String(d.stopped || '')} ${String(r?.error || '')}`
  const mGoto = /mc_goto\s+x=(-?\d+)\s+y=(-?\d+)\s+z=(-?\d+)/.exec(text)
  if (mGoto) return { x: +mGoto[1], y: +mGoto[2], z: +mGoto[3] }
  const mPlace = /ближайшее сухое место\s+(-?\d+),(-?\d+),(-?\d+)/.exec(text)
  if (mPlace) return { x: +mPlace[1], y: +mPlace[2], z: +mPlace[3] }
  return null
}

let undergroundShoreFail: { x: number; y: number; z: number; t: number } | null = null
let undergroundWaterLateralIdx = 0
function resetUndergroundWaterState () {
  undergroundShoreFail = null
  undergroundWaterLateralIdx = 0
}
async function leaveWater () {
  await sense()
  if (!sit.inWater) { undergroundShoreFail = null; return true }
  const was = fighting
  setFighting(true)
  try {
    const nowMs = typeof gameClock !== 'undefined' && typeof gameClock.now === 'function' ? gameClock.now() : Date.now()
    // W16-3a (Slot 1): затопленная пещера под потолком на y=56 (!sit.surface) тоже подземная вода, не открытый берег!
    // W70 (w69-l3-fullrun slot-1@24.5m drown at (14,57,15)): submerged below sea level (y < 61) also needs upward air escape!
    const undergroundWater = dim() === 'overworld' && (y() < 61 || !sit.surface)
    const pos0 = state.pos
    // W65 (w64-l3-fullrun slot-1@28..29m): expand recentShoreFail to 12 bl. XZ/Y so vertical bobbing in the same
    // underwater column (y=52 <-> y=56) never burns another 16-18s underwater in refuge(shore) before oxygen expires!
    const recentShoreFail = undergroundWater && !!undergroundShoreFail && !!pos0 &&
      (nowMs - undergroundShoreFail.t) < 60000 &&
      Math.hypot(pos0.x - undergroundShoreFail.x, pos0.z - undergroundShoreFail.z) < 12 &&
      Math.abs(pos0.y - undergroundShoreFail.y) < 12
    let shoreRes: any = null
    if (!recentShoreFail) {
      if (process.env.ND_REFUGE_SHORE !== '0') {
        shoreRes = await act('refuge', { shore: true, minHp: 16, maxSeconds: undergroundWater ? 8 : 25, why: 'из воды на берег' })
      } else {
        shoreRes = await act('surface', { targetY: y() + 2, timeoutSeconds: 20, preferPillar: undergroundWater })
      }
      await sense()
    }
    if (!sit.inWater) {
      if (sit.surface || y() >= 62) undergroundShoreFail = null
      return true
    }
    const shoreFailCode = shoreRes?.detail?.code || shoreRes?.code || ''
    if ((shoreFailCode === 'IN_WATER' || shoreFailCode === 'TACTICAL' || shoreRes?.status === 'interrupted') && state.pos) {
      undergroundShoreFail = { x: state.pos.x, y: state.pos.y, z: state.pos.z, t: nowMs }
    }
    // Под землёй в затопленной пещере берега нет, а отход поверху (walkAway — goto strict) там бессмыслен (wave4-ab слот 4:
    // 5 мин цикла refuge IN_WATER ↔ goto surface:strict NO_PATH до утопления на y=43): поднимаемся вверх/в потолок из воды,
    // а если surface назвал сухой выступ (wave10-fresh слот 1: ближайшее сухое место 152,31,-88) — плывём туда через goto surface:false,
    // иначе смещаемся вбок из-под воды над головой перед подъёмом!
    if (undergroundWater && !died && dim() === 'overworld') {
      const shoreCode = shoreRes?.detail?.code || shoreRes?.code || ''
      if ((shoreCode === 'IN_WATER' || shoreCode === 'TACTICAL' || shoreRes?.status === 'interrupted') && state.pos) {
        undergroundShoreFail = { x: state.pos.x, y: state.pos.y, z: state.pos.z, t: nowMs }
      }
      log(`под землёй в воде (y ${Math.round(y())}${shoreCode ? `, ${shoreCode}` : ''}) — goto surface:strict не зову, выхожу вверх из воды`)
      const targetSurfY = y() >= 48 ? Math.max(64, Math.round(y() + 6)) : Math.round(y() + 6)
      const surfRes = await act('surface', { targetY: targetSurfY, timeoutSeconds: 25, preferPillar: true })
      await sense()
      const surfNoteStillWet = surfRes?.detail?.out === false && /всё ещё в воде/i.test(String(surfRes?.detail?.note || ''))
      const surfTactical = surfRes?.status === 'interrupted' || surfRes?.code === 'TACTICAL'
      const dry = parseDryLedge(surfRes) || parseDryLedge(shoreRes)
      if (!sit.inWater && !surfNoteStillWet) {
        if (sit.surface || y() >= 62) undergroundShoreFail = null
        return true
      }
      let gotoTactical = false
      if (dry && !died) {
        const dryHigh = dry.y > y() + 4
        log(`под землёй в воде: сухой выступ ${dry.x},${dry.y},${dry.z}${dryHigh ? ' (выше свода)' : ''} — плыву туда (goto surface:false)`)
        const gRes = await act('goto', { x: dry.x, y: dry.y, z: dry.z, range: 1, surface: false, timeoutSeconds: dryHigh ? 15 : 25 })
        gotoTactical = gRes?.status === 'interrupted' || gRes?.code === 'TACTICAL'
        await sense()
        if (!sit.inWater) {
          if (sit.surface || y() >= 62) undergroundShoreFail = null
          return true
        }
      }
      // W65 (w63-l3-fullrun slot-1@108m & w64-l3-fullrun slot-1@29.1m): when TACTICAL aborts surface/goto underwater
      // (drowning / drowned mob), run TACTICAL-immune `unstuck` toward the dry ledge (or straight up) to physically
      // swim out / notch air instead of looping 0-ms TACTICAL aborts until drowning!
      if ((surfTactical || gotoTactical) && (sit.inWater || surfNoteStillWet) && !died) {
        log(`под землёй в воде: surface/goto прерваны TACTICAL — физический выход unstuck${dry ? ` к ${dry.x},${dry.y},${dry.z}` : ''}`)
        await act('unstuck', dry ? { x: dry.x, y: dry.y, z: dry.z } : {})
        await sense()
        if (!sit.inWater) {
          if (sit.surface || y() >= 62) undergroundShoreFail = null
          return true
        }
      }
      if (sit.inWater && !died) {
        const tUp = await act('tunnel', { direction: 'up', length: 3, timeoutSeconds: 20 })
        await sense()
        if (!sit.inWater) {
          if (sit.surface || y() >= 62) undergroundShoreFail = null
          return true
        }
        const upBlocked = !!(tUp?.detail?.stopped || tUp?.error || (tUp && tUp.status !== 'done'))
        if (sit.inWater && !died && upBlocked && state.pos) {
          const cardinals: Array<[string, number, number]> = [['east', 6, 0], ['south', 0, 6], ['west', -6, 0], ['north', 0, -6]]
          const [cardDir, dx, dz] = cardinals[undergroundWaterLateralIdx++ % cardinals.length]
          const stopWhy = String(tUp?.detail?.stopped || tUp?.error || 'вода сверху').slice(0, 60)
          log(`под землёй в воде: подъём вверх не прошёл (${stopWhy}) — смещаюсь вбок (${cardDir}) из-под воды`)
          const latG = await act('goto', { x: Math.round(state.pos.x + dx), y: Math.round(state.pos.y + 2), z: Math.round(state.pos.z + dz), range: 2, surface: false, timeoutSeconds: 15 })
          await sense()
          if (sit.inWater && !died && (latG?.status === 'interrupted' || latG?.code === 'TACTICAL')) {
            await act('unstuck', dry ? { x: dry.x, y: dry.y, z: dry.z } : {})
            await sense()
          }
          if (sit.inWater && !died) {
            await act('tunnel', { direction: cardDir, length: 4, torchEvery: 0, timeoutSeconds: 20 })
            await sense()
          }
        }
      }
      if (!sit.inWater && (sit.surface || y() >= 62)) undergroundShoreFail = null
      return !sit.inWater
    }
    if (shoreRes?.detail?.shoreProgress && shoreRes.detail.target) return false
    for (let k = 0; k < 2 && sit.inWater && !died && state.pos && (process.env.ND_OW_WATER_UP !== '1' || sit.surface); k++) {
      const w = await walkAway(12, k ? 1.2 : 0)
      await sense()
      if (w && w.status !== 'done' && (w.code === 'NO_PATH' || w.code === 'TACTICAL')) break
    }
  } finally { setFighting(was) }
  if (!sit.inWater) undergroundShoreFail = null
  return !sit.inWater
}

async function waterNear (r = 6) {
  const o = await act('observe', { radius: Math.max(r, 8) })
  return (Array.isArray(o.detail && o.detail.blocks) ? o.detail.blocks : []).some(b => b && b.name === 'water' && (b.dist ?? 99) <= r)
}

async function waitDugOut () {
  if (process.env.ND_OW_BURIAL_STEP === '1' && dim() === 'overworld') {
    log('in_wall — сразу освобождаюсь: видимая копка или физический шаг')
    const was = fighting
    setFighting(true)
    try { await act('unstuck', { cause: 'in_wall' }); await sense() } finally { setFighting(was) }
    return
  }
  if (process.env.ND_OW_DEATH_WATER === '1' && dim() === 'overworld' && sit.inWater && !died) { await leaveWater(); return }
  log('завалило — не копаю, жду, пока автопилот откопает')
  const was = fighting
  setFighting(true)
  try {
    for (let i = 0; i < 8 && !died; i++) {
      if (sit.inWater && process.env.ND_OW_DEATH_WATER !== '0') { await leaveWater(); return }
      await act('wait', { seconds: 2 })
      await sense()
      if (!sit.buried) return
      if (sit.inWater && process.env.ND_OW_DEATH_WATER !== '0') { await leaveWater(); return }
    }
  } finally { setFighting(was) }
}

// Навык отказал из-за моба рядом: штрек («дойдёт до меня»), литьё (CAST_UNSAFE), подъём («видит меня — спиной не полезу»).
const MOB_BLOCKED = /дойдёт до меня|блоках (впереди|позади|снизу|сверху)|бл. (снизу|сверху)|бл. на моём уровне, вплотную|CAST_UNSAFE|видит меня — спиной/
async function mobInTheWay (r) {
  const why = String((r && r.detail && r.detail.stopped) || '')
  if (died || !MOB_BLOCKED.test(why)) return false
  // Отказ штрека из закрытой клетки: эта стена ещё цела. tunnelAway проверит другой
  // выход, а реальный урон по-прежнему обработает act.
  if (r.detail?.threat?.rockBetween && r.detail.threat.inPath && tunnelingAway &&
      sit.work?.sealed && !r.detail.walked && !r.detail.dug) return false
  if (r.mobAnswered) return true
  r.mobAnswered = true
  log(`моб мешает работе — отвечаю: ${why.slice(0, 80)}`)
  setFighting(true)
  try {
    await answerThreat()
    if (process.env.ND_CROWD_REFUGE !== '0' && !died && !sit.foes && !sit.inWater) await act('wait', { seconds: 3 })
  } finally { setFighting(false) }
  return true
}

const CAVE_FOES = /^(zombie|husk|drowned|skeleton|stray|creeper|spider|cave_spider|enderman|witch|zombie_villager|slime|silverfish|bogged)$/
function cavesFoes (o) {
  const ents = (o && o.detail && Array.isArray(o.detail.entities)) ? o.detail.entities : []
  const f = ents.filter(e => CAVE_FOES.test(String(e.name || '').toLowerCase()) && (e.dist ?? 99) <= 24)
  return f.length ? f.map(e => e.name).slice(0, 4).join(', ') : ''
}

export { refugeRunning, awaitRefuge, afterRefuge, refugeRun, boxAndDown, markSealedBurrow, inSealedBurrow, resetSealedBurrow, tunnelAway, hurtCause, hurtSource, awayFromWater, inlandWaterOrigin,
  awayFromDanger, answerThreat, leaveWater, parseDryLedge, resetUndergroundWaterState, waitDugOut, MOB_BLOCKED, mobInTheWay, CAVE_FOES, cavesFoes }

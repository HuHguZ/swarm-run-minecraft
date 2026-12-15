'use strict'
// Угрозы: аварийный отход автопилота, ответ на угрозу, бой или уход, вода и мобы на пути.
import { call, sleep } from './rpc'
import { state, sit, refugeSeenAt, lastRefuge, died, fighting, dangerZone, setDangerZone, setFighting, setLastRefuge,
  setRefugeSeenAt, strategyInterrupted } from './state'
import { log } from './log'
import { have, y, dim, RAW, FOOD, goldOn, armorPointsNow } from './queries'
import { acceptResult, sense, nearWalkers } from './observe'
import { act } from './act'
import { closedShelter } from './guards'
import { walkAway, awayFrom } from './travel'
import { eatTo, ensurePick } from './kit'
import { toSurface } from './underground'
import { goldUp } from './nether-trip'
import * as gameClock from '../src/game-clock'
const refugeRunning = () => state.busy === 'refuge' || refugeSeenAt > 0
// Уровень угрозы сам по себе не означает, что кто-то уже отвечает за тело.
// Нужна действующая аренда исполнителя. Короткий щит при мирном маршруте
// остаётся локальной защитой, движение после него продолжит сам маршрут.
function defenseOwnsBody () {
  const t = state.tactics
  return t?.active === true && (t.owner === 'Emergency' || t.owner === 'Tactical' && (t.action !== 'Shield' || t.threatLevel >= 2))
}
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
async function afterRefuge (noBox = false, cornered = false, noFood = false, tacInterrupted = false) {
  if (died) return
  await sense()
  if (!sit.foes || died || state.tactics?.owner && defenseOwnsBody()) return
  const was = fighting
  setFighting(true)
  try {
    const first = (sit.fight && sit.fight.first) || sit.first || {}
    const creeperOrder = (sit.fight && Array.isArray(sit.fight.order)) ? sit.fight.order : []
    if (process.env.ND_CREEPER_DODGE !== '0' && creeperOrder.some(o => o && o.name === 'creeper' && o.dist <= 8)) {
      const afterBlocksCr = typeof have === 'function'
        ? have(/^(cobblestone|cobbled_deepslate|dirt|netherrack|blackstone|stone|andesite|diorite|granite|tuff|sandstone)$|_planks$/)
        : 0
      const mobInCellCr = (Number.isFinite(first.dist) && first.dist <= 1.9) ||
        creeperOrder.some(o => o && Number.isFinite(o.dist) && o.dist <= 1.9)
      // W196 (w195-l3/s2@47.7m Zombie+Creeper at y=-52, hp=9, 534 blocks): after TACTICAL-aborted refuge
      // ("бегство 0.1с"), NEVER launch another open act('refuge', {minHp:20}) without boxing first!
      // Seal fast shelter(box) when cell is clear & blocks>=6; if mob is in cell, TACTICAL, or box fails, flee(15)!
      if (!sit.inWater && !mobInCellCr && afterBlocksCr >= 6) {
        log('после отхода рядом крипер — закрываюсь коробкой (box), не бегом')
        const bxCr = await act('shelter', { mode: 'box' })
        if (died) return
        if (typeof closedShelter === 'function' ? closedShelter(bxCr) : !!(bxCr && bxCr.detail && bxCr.detail.sealed)) {
          if (typeof markSealedBurrow === 'function') markSealedBurrow()
          return
        }
      }
      if (tacInterrupted || mobInCellCr || (state.health ?? 20) <= 10) {
        log(`после отхода рядом крипер (${mobInCellCr ? 'моб в клетке' : tacInterrupted ? 'после TACTICAL' : `хп ${Math.round(state.health ?? 0)}`}) — рву дистанцию (flee), не повторный refuge`)
        await act('flee', { timeoutSeconds: 15 })
        return
      }
      log('после отхода рядом крипер — в коробку и пересидеть, а не бегом к той же работе')
      await act('refuge', { minHp: 20, maxSeconds: 60, stayIn: true, why: 'крипер рядом после уклона' })
      return
    }
    const unarmoredPiglin = dim() === 'the_nether' && (typeof goldOn === 'function' ? !goldOn() : false) && first.name === 'piglin'
    // W145-ред: ферма W145 — отказ боя от лучника без щита сбивает скелетов (5→2), но ветки
    // «толпа >=2 под землёй» (crowdedUnder) и «нет регена» (noRegen) заводят в зомби-толпу
    // (Zombie 2→7, Ad-reach 4→2). Оставляю только rangedNoShield; crowdedUnder/noRegen убраны —
    // возврат к бою с 2 зомби, как в W144 (там Zombie было всего 2).
    const shieldHere = have('shield') > 0 || /shield/.test(JSON.stringify(state.offHand || ''))
    const rangedNoShield = ((sit.fight && sit.fight.order) || []).some(o => o && o.ranged && o.name !== 'witch') && !shieldHere
    // W159 (#685, w158-l25-ne-run slot-4@19.9m): after refuge heals from a blaze/brute/hoglin/wither/ghast bailout,
    // NEVER walk into ordinary melee fight() against Nether heavy/fire/ranged foes (blaze skill uses shield/cover!).
    const netherHeavyRe = /^(blaze|piglin_brute|hoglin|wither_skeleton|ghast)$/
    const netherHeavy = dim() === 'the_nether' && (
      netherHeavyRe.test(String(first.name || '')) ||
      ((sit.fight && Array.isArray(sit.fight.order)) ? sit.fight.order.some(o => o && netherHeavyRe.test(String(o.name || ''))) : false)
    )
    // W180 (w179-l3 s2@150m NO_FOOD=32 & s3@17m): when refuge just returned NO_FOOD at hp<16 with 0 food and food<18,
    // NEVER launch fightOrLeave() — fight refuses "нечем восстановить здоровье" and recurses back into refugeRun(NO_FOOD) 32x in 1s!
    const noFoodCantFight = noFood && (state.health ?? 20) < 16 &&
      (typeof have === 'function' ? (!have(FOOD) && !have(RAW)) : true) && (state.food ?? 20) < 18
    const noFight = first.name === 'drowned' || first.name === 'witch' || unarmoredPiglin || rangedNoShield || netherHeavy || noFoodCantFight || ((sit.fight && sit.fight.order) || []).some(o => o && o.name === 'drowned' && o.dist <= 10)
    if (sit.foes <= 2 && sit.armed && !sit.inWater && !first.swelling && !noFight && (state.health ?? 0) >= 10 && sit.verdict !== 'уходить') {
      log(`после отхода рядом ${sit.foes} — дерусь`)
      await fightOrLeave({ timeoutSeconds: 30, retreatAtHealth: 7 })
    } else {
      log(`после отхода рядом ${sit.foes} — не дерусь, ухожу`)
      // W192 (w191-l3 s4@9.5m Zombie) + W197 (w196-l3/s3@26.7m Skeleton CORNERED hp=7->3 -> shelter(enter) reflex -> refuge DIED):
      // when CORNERED at critical HP in Overworld against >=3 foes (hp<=4) OR an unshielded ranged mob (hp<=7),
      // seal fast 0.4s shelter(box) (when >=6 blocks & cell clear) or immediately flee(20) instead of digging an open
      // depth:2 pit under arrows/crowd! Preserves W30-4a (melee zombies, hp=5) and W173-2b (0 blocks -> side alcove).
      const afterBlocks = typeof have === 'function'
        ? have(/^(cobblestone|cobbled_deepslate|dirt|netherrack|blackstone|stone|andesite|diorite|granite|tuff|sandstone)$|_planks$/)
        : 0
      const afterOrder = (sit.fight && Array.isArray(sit.fight.order)) ? sit.fight.order : []
      const mobInCellAfter = (!first.ranged && Number.isFinite(first.dist) && first.dist <= 1.9) ||
        afterOrder.some(o => o && !o.ranged && Number.isFinite(o.dist) && o.dist <= 1.9)
      const corneredCriticalFastBox = cornered && dim() === 'overworld' && !sit.inWater && first.name !== 'witch' && (
        (!sit.surface && (state.health ?? 20) <= 8 && afterBlocks >= 6) ||
        ((state.health ?? 20) <= 4 && (sit.foes ?? 0) >= 3 && afterBlocks >= 6) ||
        ((state.health ?? 20) <= 7 && rangedNoShield)
      )
      if (corneredCriticalFastBox) {
        if (afterBlocks >= 6 && !mobInCellAfter) {
          log(`после отхода CORNERED при хп ${Math.round(state.health ?? 0)} (${rangedNoShield ? 'стрелок без щита' : `толпа ${sit.foes}`}) — быстрая коробка (box), не открытая копка вниз`)
          const bx = await act('shelter', { mode: 'box' })
          if (died) return
          if (typeof closedShelter === 'function' ? closedShelter(bx) : !!(bx && bx.detail && bx.detail.sealed)) {
            if (typeof markSealedBurrow === 'function') markSealedBurrow()
            return
          }
        }
        log(`после отхода CORNERED при хп ${Math.round(state.health ?? 0)} (${rangedNoShield ? 'стрелок без щита' : `толпа ${sit.foes}`}) — не копаю яму под ударами, рву дистанцию (flee)`)
        await act('flee', { timeoutSeconds: 20 })
        return
      }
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
        // W173 (w172-l3 s2@41..55m at (149,-17,-15): hp=2, 0 filler blocks -> 20+x CORNERED + "потолок открыт и нечем закрыть" loop):
        // when cornered underground with a pickaxe and 0 blocks to seal the ceiling, carve a 2-bl. side alcove into rock
        // to break out of the open ledge and harvest cobblestone blocks for sealing!
        const shWhy = `${String(sh?.detail?.stopped || '')} ${String(sh?.detail?.note || '')}`
        if (!sit.surface && /нечем закрыть/.test(shWhy) && !died) {
          const alcoveIdx = ((afterRefuge as any)._alcoveDir || 0) % 4
          ;(afterRefuge as any)._alcoveDir = alcoveIdx + 1
          const alcoveDir = ['north', 'east', 'south', 'west'][alcoveIdx]
          log(`после отхода в пещере нечем закрыть потолок — вгрызаюсь на 2 бл. в стену (${alcoveDir}) за блоками и нишей`)
          await act('tunnel', { direction: alcoveDir, length: 2, torchEvery: 0, allowLowHp: true, timeoutSeconds: 15 })
          if (died) return
        }
      }
      // W27 + W197: if refuge just returned NO_BLOCKS, or already failed CORNERED+TACTICAL, do NOT re-enter boxAndDown -> refuge loop!
      const canBoxDown = !noBox && !(cornered && tacInterrupted) && !noFoodCantFight && first.name !== 'witch' && have(/_pickaxe$/) > 0
      if (!sit.surface && canBoxDown && process.env.ND_CROWD_REFUGE !== '0' && await boxAndDown(`после отхода рядом ${sit.foes} — коробка и вниз`)) return
      await act('flee', { timeoutSeconds: 20 })
      // W169 (w168-l3-fullrun s4@31.8m): never stand still eating in the open at hp<=6 or under foes/night surface!
      if (!died) await sense()
      const unsafeOpenEat = (state.health ?? 20) <= 6 || (rangedNoShield && sit.surface && sit.night && (sit.foes ?? 0) > 0)
      if (!died && !unsafeOpenEat && (have(FOOD) || have(RAW)) && (state.food ?? 20) < 20 && (state.health ?? 20) <= 14) await act('eat')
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
  const hpBeforeRefuge = state.health ?? 20
  let r
  try { r = await act('refuge', { minHp, maxSeconds, why, ...(untilDawn ? { untilDawn: true } : {}), ...(stayIn ? { stayIn: true } : {}) }) } finally { setFighting(was) }
  const d = (r && r.detail) || {}
  if (d.how) log(`отход: ${d.note || d.how}${d.code && d.code !== 'OK' ? ` [${d.code}]` : ''}`)
  const sealedRefuge = !!(d.box && d.box.sealed === true) || ((d.how === 'box' || d.how === 'коробка') && d.box?.sealed !== false)
  if (stayIn && d.stayed && sealedRefuge) markSealedBurrow()
  if (await tunnelAway(d.code, d, hpBeforeRefuge)) return r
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
  // W207 (w206-l3/s4@135m: returned from Nether at night with hp=9, 0 food -> refuge built a sealed NO_FOOD box
  // under 3 night foes -> afterRefuge broke out of the sealed box into flee(20) -> killed by Skeleton):
  // on OW night surface when refuge ALREADY sealed a NO_FOOD box at hp<=10 under live foes, stay sealed 15s!
  if (dim() === 'overworld' && sit.night === true && sit.surface === true && !died &&
      d.code === 'NO_FOOD' && sealedRefuge && (d.hp ?? state.health ?? 20) <= 10 && (sit.foes ?? 0) > 0) {
    markSealedBurrow()
    log(`в закрытой коробке ночью без еды (хп ${Math.round(d.hp ?? state.health ?? 0)}, врагов ${sit.foes}) — не выхожу в бегство под стрелы, пережидаю 15 с`)
    const wn = await act('wait', { seconds: 15 })
    if (wn && (wn.status === 'interrupted' || wn.code === 'TACTICAL') && typeof resetSealedBurrow === 'function') {
      resetSealedBurrow()
    }
    return r
  }
  const tacInterrupted = !!(r && (r.status === 'interrupted' || r.code === 'TACTICAL'))
  await afterRefuge(d.code === 'NO_BLOCKS', d.code === 'CORNERED', d.code === 'NO_FOOD', tacInterrupted)
  return r
}

let boxingDown = false
let lastSealedBurrowAt = -Infinity
let lastSealedBurrowPos = null
let rangedStallAt = -Infinity
let rangedStallPos: { x: number; z: number } | null = null
function markSealedBurrow () {
  lastSealedBurrowAt = gameClock.now()
  lastSealedBurrowPos = state.pos ? { x: state.pos.x, y: state.pos.y, z: state.pos.z } : null
}
function resetSealedBurrow () {
  lastSealedBurrowAt = -Infinity
  lastSealedBurrowPos = null
}
function inSealedBurrow (maxAgeMs = 45000) {
  if (sit.surface === true) return false
  // W159 (w158-l3-fullrun s1@+115m: hp3 with 2 visible zombies inside/breaching box logged «уже закрыт в укрытии» -> wait 6 -> DIED):
  // if any hostile foe is visible within melee breach distance (<= 2.8 bl.), the enclosure is breached — NEVER sealed!
  const closeVisibleFoe = (sit.foes ?? 0) > 0 && (
    ((sit.first && Number.isFinite(sit.first.dist)) ? sit.first.dist <= 2.8 : false) ||
    (((sit.fight && Array.isArray(sit.fight.order)) ? sit.fight.order : []).some(o => o && Number.isFinite(o.dist) && o.dist <= 2.8))
  )
  if (closeVisibleFoe) return false
  if (sit.work && sit.work.sealed === true) return true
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
    // W186 (w185-l3 s2@7.9m Skeleton at (50,64,2)): refuge(stayIn:true) already built a sealed 4/4 box
    // (code=NO_FOOD, walls=4, roof=true, floor=true), then shelter(enter, depth:2) broke the box open
    // straight into an unshielded Skeleton -> DIED! Stay sealed in the finished box instead of digging down
    // when NO_FOOD or unshielded ranged foe is outside (preserves W15-1b where detail.healed === true).
    const alreadySealedBox = sealedBox || (!!(sit.work && sit.work.sealed === true) && (r.detail.how === 'box' || r.detail.how === 'коробка'))
    const hasShieldNow = typeof have === 'function'
      ? (have('shield') > 0 || /shield/.test(JSON.stringify(state.offHand || '')))
      : false
    const rangedOutside = /skeleton|stray|bogged|pillager|witch|лучник/i.test(
      String(why || '') + ' ' + String(sit.first?.name || '') + ' ' + JSON.stringify(sit.fight?.order || '')
    )
    if (alreadySealedBox && r.detail.healed !== true && (r.detail.code === 'NO_FOOD' || (rangedOutside && !hasShieldNow))) {
      markSealedBurrow()
      log(`уже закрыт в коробке (${r.detail.code || 'стрелок без щита'}) — не вскрываю коробку через shelter(enter)`)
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
    // W154 (#7, W153 Drowned r1/s3: нора под затопленной клеткой → «нора на 6 вниз залита водой», потолок не
    // ставлю, хп 2 → 0): не выбираю затопленную нору — видимая вода рядом означает, что копка вниз зальёт нору
    // (утопление). Вместо копки в воду остаюсь в закрытой коробке.
    if (await waterNear(5)) {
      log(`вода видна рядом — нору вниз не копаю (затопленная нора = утопление); остаюсь в коробке`)
      markSealedBurrow()
      return true
    }
    // W160 (w159-l3-fullrun s1@36.3m: refuge returned NO_FOOD: карман on surface under 3 zombies, then boxAndDown
    // dug shelter enter depth:3 -> interrupted by reflex at depth 1 with ПОТОЛОК ОТКРЫТ -> DIED):
    // under >= 2 surface foes when refuge did NOT seal a 4/4 box, try instant 0.4s shelter box first; and when
    // digging down under active foes, use fast depth:2 instead of slow depth:3!
    if (!sealedBox && sit.surface && (sit.foes ?? 0) >= 2 && dim() === 'overworld' && !died) {
      const bx = await act('shelter', { mode: 'box' })
      if (died) return true
      if (closedShelter(bx)) { markSealedBurrow(); log('толпа поверху — закрылся быстрой коробкой'); return true }
    }
    const h = await act('shelter', { mode: 'enter', depth: (sit.foes ?? 0) > 0 ? 2 : 3 })
    if (died) return true
    if (closedShelter(h)) { markSealedBurrow(); log('коробка → нора из неё: дальше работаю снизу'); return true }
    // Обновляем sense() до возврата, чтобы не логировать устаревшее «хп 20» после падения в пещеру.
    await sense()
    log('из коробки вниз не вышло')
    return false
  } finally { setFighting(was); boxingDown = false }
}

let tunnelingAway = false
async function tunnelAway (code, detail: any = null, hpBefore: number | null = null) {
  if (process.env.ND_CROWD_REFUGE === '0' || code !== 'NO_FOOD' || died || tunnelingAway) return false
  tunnelingAway = true
  try { return await tunnelAwayBody(detail, hpBefore) } finally { tunnelingAway = false }
}
async function tunnelAwayBody (detail: any = null, hpBefore: number | null = null) {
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
  // W181 (w180-l3 s1@20.6m: refuge started at hp=10 and returned NO_FOOD pocket with hp=4->4 after taking -6 HP
  // during refuge -> tunnelAwayBody saw detail.hp0===detail.hp===4 and thought shelter was sealed -> shelter:TACTICAL -> DIED):
  // also check hpAfter < hpBefore - 1 so a refuge that lost HP while retreating NEVER claims sealedLowHp!
  const hpAfterRefuge = Number.isFinite(detail?.hp) ? detail.hp : hp
  const refugeTookHit = (detail && Number.isFinite(detail.hp0) && Number.isFinite(detail.hp) && detail.hp < detail.hp0 - 1) ||
    (Number.isFinite(hpBefore) && hpAfterRefuge < hpBefore - 1)
  const boxShell = detail?.how === 'box' || detail?.how === 'коробка' || detail?.box?.sealed === true
  // W180 (w179-l3 s3@18.6m: hp=10.93 inside freshly built sealed коробка with 0 hits taken broke open all 4 walls
  // straight into Zombies -> hp 11->5->0): keep wounded hp<=11 bots sealed in a fresh boxShell (preserves W133/s11 at hp=12).
  const sealedLowHp = !refugeTookHit && ((hp <= 10 && !!detail?.stayed) || (hp <= 11 && boxShell))
  if (sealedLowHp && (boxShell || !bearingCount || !safeDirs.length)) {
    // W188 (w187-l3 s1@23.9m Zombie at (35,16,33), hp=1, NO_FOOD: карман): at critical 1-shot HP (<=4) inside
    // a confirmed-sealed pocket/box (0 damage taken during refuge), NEVER call shelter(enter, depth:2) — reflex
    // interrupts it, returns false, and refugeRun falls through to afterRefuge -> flee(20) straight into the Zombie!
    const confirmedCover = boxShell || detail?.sealed === true || sit.work?.sealed === true
    if (hp <= 4 && confirmedCover && !sit.inWater) {
      log(`закрыт под землёй на критическом хп ${Math.round(hp)} (еды нет, враги рядом) — карман/коробку не ломаю, остаюсь внутри`)
      markSealedBurrow()
      return true
    }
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
  let mobBlockedOpen = false
  for (const dir of dirs) {
    const t = await act('tunnel', { direction: dir, length: 10, torchEvery: 0, timeoutSeconds: 60 })
    if (died) return true
    // W133/s11: act мог сам отступить и поставить новую коробку за 56 блоков.
    // Следующее направление рассчитано ещё для прежнего укрытия.
    if (t.mobAnswered || (state.health ?? hp) < hp ||
        (pos && state.pos && Math.hypot(state.pos.x - pos.x, state.pos.y - pos.y, state.pos.z - pos.z) >= 5)) return true
    if (((t.detail && t.detail.walked) || 0) >= 5) return true
    if (!t.detail?.threat?.rockBetween && typeof MOB_BLOCKED !== 'undefined' && MOB_BLOCKED.test(String(t.detail?.stopped || ''))) {
      mobBlockedOpen = true
    }
    if (t.status === 'interrupted' || t.code === 'TACTICAL') {
      if (sealedLowHp && !sit.inWater) await act('wait', { seconds: 8 })
      return sealedLowHp
    }
  }
  if (sealedLowHp && !sit.inWater) { await act('wait', { seconds: 8 }); return true }
  if (mobBlockedOpen && !sit.inWater && !died) {
    log('штрек прочь упёрся в открытого моба — рву дистанцию (flee), а не стою')
    await act('flee', { timeoutSeconds: 15 })
    return true
  }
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
  if (state.pos) setDangerZone({ x: state.pos.x, y: state.pos.y, z: state.pos.z, until: gameClock.now() + 300000, why, exitAttempt: 0 })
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
  if (died || defenseOwnsBody()) return
  // В ответе на урон act() может сам получить урон. Пока исходный ответ
  // не завершён, только арбитр вправе перехватить управление на новом тике.
  const was = fighting
  setFighting(true)
  try { return await respondToThreat(cause, source) } finally { setFighting(was) }
}
async function respondToThreat (cause, source) {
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
    const hpNow = state.health ?? 20
    const shot = /arrow|trident/.test(String(cause)) || source === 'skeleton' || source === 'stray'
    const shieldHere = have('shield') > 0 || /shield/.test(JSON.stringify(state.offHand || ''))
    // W146 (R1/s4, seed 1049, Недер: «бьёт невидимый (arrow skeleton)» хп16 → «дальше дело» → смерть от стрелы):
    // атакующий вне зоны видимости и вне fight.order — rangedNoShield (смотрит только fight.order) его не видит,
    // стрела бьёт без прямой видимости. Поднял порог отхода до хп<18 (при хп16 два попадания стрелы уже критично)
    // и щит/стрейф против стрелных атак ВНЕ fight.order: со щитом рефлекс (projectile-evasion) поднимает щит
    // на выстрел и стрейфит по лучу; без щита перед невидимым стрелком — отход, а не «дальше дело».
    if (hpNow < 18 || (shot && !shieldHere)) {
      // W200 (w199-l3/s3@99.3m Ghast player_explosion on y=46 ledge -> open refugeRun stepped off ledge into y=27 lava):
      // in the Nether, NEVER call open refugeRun on invisible damage — seal shelter(box) or ne_burrow in place!
      if (dim() === 'the_nether' && !sit.inLava) {
        const neInvBlocks = typeof have === 'function'
          ? have(/^(cobblestone|cobbled_deepslate|dirt|netherrack|blackstone|stone|basalt|polished_basalt|nether_bricks|polished_blackstone_bricks|cracked_polished_blackstone_bricks)$|_planks$/)
          : 0
        if (neInvBlocks >= 6) {
          log(`бьёт невидимый в Аду (${cause}${source ? ' ' + source : ''}), хп ${Math.round(hpNow)} — закрываюсь коробкой (box), не бегом refuge над лавой`)
          const bxInv = await act('shelter', { mode: 'box' })
          if (!died && (typeof closedShelter === 'function' ? closedShelter(bxInv) : !!(bxInv && bxInv.detail && bxInv.detail.sealed))) {
            markSealedBurrow()
            return
          }
        }
        if (!died && (have(/_pickaxe$/) > 0 || neInvBlocks >= 4)) {
          log(`бьёт невидимый в Аду (${cause}${source ? ' ' + source : ''}), хп ${Math.round(hpNow)} — ухожу в ne_burrow, не refuge`)
          const bwInv = await act('ne_burrow', { why: 'невидимый урон в Аду (гаст/стрелы)' })
          if (!died && bwInv && bwInv.detail && (bwInv.detail.ok || bwInv.detail.sealed === true)) {
            markSealedBurrow()
            return
          }
        }
        return
      }
      await refugeRun(`бьёт невидимый (${cause}${source ? ' ' + source : ''}), хп ${Math.round(hpNow)} — отход от стрел`, { minHp: 18, maxSeconds: 60 })
      return
    }
    log(`бьёт невидимый (${cause}${source ? ' ' + source : ''}), хп ${Math.round(hpNow)} — щит/стрейф, дальше дело`)
    return
  }
  if (first.swelling) {
    const hpBeforeSw = state.health ?? 20
    const fl = await act('flee', { timeoutSeconds: 15 })
    // W191 (w190-l3/s3@47.7m): если подземный flee от шипящего крипера прерван TACTICAL с потерей >=3 хп
    // (или hp<=12), крипер уже не шипит/взорвался или нас жмут зомби/скелет — закрываемся TACTICAL-иммунным
    // refugeRun(stayIn:true) вместо 2-го открытого flee(15) в пещере!
    if (!died && dim() === 'overworld' && !sit.surface && !sit.inWater &&
        (fl?.status === 'interrupted' || fl?.code === 'TACTICAL') &&
        ((state.health ?? 20) <= hpBeforeSw - 3 || (state.health ?? 20) <= 12)) {
      await sense()
      if (!died && !sit.inWater && !sit.first?.swelling && !sit.fight?.first?.swelling) {
        await refugeRun('побег от крипера прерван тактикой в пещере — закрываюсь и лечусь', { minHp: 18, maxSeconds: 30, stayIn: true })
      }
    }
    return
  }
  // W16-3b (Slot 3), W26 (slot-3@23.6m), W27 (slot-1@110m Witch & slot-2@43m Skeleton):
  // при критически малом хп (<= 8) и врагах рядом:
  // 1) если уже закрыт в герметичной коробке/норе (inSealedBurrow), НЕ вылезать наружу;
  // 2) против ведьмы (зелья пробивают щит и броню; без кирки коробка даёт NO_BLOCKS) — немедленно рвать дистанцию (>12 бл.) и есть;
  // 3) против стрелка без щита (скелет на склоне, где 4-стенная коробка не встаёт и refuge падает в бегство) — при наличии кирки
  //    сначала уйти в 2-блочную закрытую нору под ноги (shelter enter depth:2), а при неудаче — refuge(stayIn).
  const shield = have('shield') > 0 || /shield/.test(JSON.stringify(state.offHand || ''))
  if (sit.foes > 0 && (state.health ?? 20) <= 8 && !sit.inWater && !died) {
    // W159 (w158-l3-fullrun s1@+115m) + W168 (w167-l3-fullrun s3@44.4m hp=3 foes=2 wait(6) -> Zombie):
    // NEVER stay in wait(6) claiming «уже закрыт в укрытии» when open sky (sit.surface), when sit.work.sealed
    // is explicitly false (stale burrow latch after breach!), when hp<=4 without confirmed sit.work.sealed===true,
    // OR when a visible foe is within melee breach distance; and if wait(6) is interrupted, reset the latch!
    const sealedNow = sit.work?.sealed === true
    const breachDist = sealedNow ? 2.8 : 4.0
    const foeInsideOrAdjacent = (Number.isFinite(first.dist) && first.dist <= breachDist) ||
      (((sit.fight && Array.isArray(sit.fight.order)) ? sit.fight.order : []).some(o => o && Number.isFinite(o.dist) && o.dist <= breachDist))
    const openRoofUnsealed = sit.work?.sealed === false && sit.work?.roof === false
    const confirmedSealed = sealedNow || (inSealedBurrow() && !openRoofUnsealed)
    if (confirmedSealed && sit.surface !== true && !foeInsideOrAdjacent) {
      log(`критически мало хп (${Math.round(state.health ?? 0)}) при врагах (${sit.foes}), но уже закрыт в укрытии — не вылезаю наружу`)
      const w = await act('wait', { seconds: 6 })
      const waitBroken = !!(w && (w.status === 'interrupted' || w.status === 'timeout' || w.code === 'TACTICAL' || w.code === 'TIMEOUT' ||
        /reflex|прервано|TACTICAL/i.test(String(w.error || w.detail?.stopped || ''))))
      if (waitBroken && typeof resetSealedBurrow === 'function') {
        resetSealedBurrow()
      }
      return
    }
    if ((sit.surface === true || foeInsideOrAdjacent || openRoofUnsealed) && typeof resetSealedBurrow === 'function') {
      resetSealedBurrow()
    }
    if (first.name === 'witch') {
      log(`критически мало хп (${Math.round(state.health ?? 0)}) против ведьмы — рву дистанцию вне броска зелий`)
      await act('flee', { timeoutSeconds: 20 })
      if (!died && (have(FOOD) || have(RAW)) && (state.food ?? 20) < 20) await act('eat')
      return
    }
    const fightOrder = (sit.fight && Array.isArray(sit.fight.order)) ? sit.fight.order : []
    const rangedFoe = (first.ranged && first.name !== 'witch') ? first : fightOrder.find(o => o && o.ranged && o.name !== 'witch')
    // W206 (w205-l3/s3@12.6m + s4@16.6m: cave Skeleton y=17..22 hp=2..9 -> shelter(enter) TACTICAL-interrupted in 0.1s):
    // underground in OW against a ranged foe with >=6 blocks & clear cell, seal instant shelter(box) BEFORE slow shelter(enter)!
    const caveRangedBlocks = typeof have === 'function'
      ? have(/^(cobblestone|cobbled_deepslate|stone|dirt|tuff|andesite|diorite|granite|netherrack|blackstone|sandstone)$|_planks$/)
      : 0
    const caveRangedMobInCell = (!first.ranged && Number.isFinite(first.dist) && first.dist <= 1.9) ||
      fightOrder.some(o => o && !o.ranged && Number.isFinite(o.dist) && o.dist <= 1.9)
    if (rangedFoe && !shield && dim() === 'overworld' && !sit.surface && caveRangedBlocks >= 6 && !caveRangedMobInCell) {
      log(`критически мало хп (${Math.round(state.health ?? 0)}) в пещере против стрелка (${rangedFoe.name}) — мгновенная коробка (box) до норы`)
      const bxCaveRanged = await act('shelter', { mode: 'box' })
      if (died) return
      if (typeof closedShelter === 'function' ? closedShelter(bxCaveRanged) : !!(bxCaveRanged && bxCaveRanged.detail && bxCaveRanged.detail.sealed)) {
        markSealedBurrow()
        return
      }
    }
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
    // W200 (w199-l25/s3@48.2m Piglin Brute hp=7 -> refuge(stayIn): DIED in 2s):
    // in the Nether at hp<=8 with foes, NEVER call open refugeRun — seal fast shelter(box) if cell clear & >=6 blocks, else flee!
    if (dim() === 'the_nether' && !sit.inLava) {
      const neCritBlocks = have(/^(cobblestone|cobbled_deepslate|stone|dirt|tuff|andesite|diorite|granite|netherrack|blackstone|basalt|polished_basalt|nether_bricks|polished_blackstone_bricks|cracked_polished_blackstone_bricks)$|_planks$/)
      const neMobInCell = (!first.ranged && Number.isFinite(first.dist) && first.dist <= 1.9) ||
        fightOrder.some(o => o && !o.ranged && Number.isFinite(o.dist) && o.dist <= 1.9)
      const neOpenVolley = sit.surface === true && (sit.foes ?? 0) >= 5
      if (neCritBlocks >= 6 && !neMobInCell && !neOpenVolley) {
        log(`в Аду критически мало хп (${Math.round(state.health ?? 0)}) при врагах (${sit.foes}) — ставлю shelter(box), не refuge`)
        const bxCritNe = await act('shelter', { mode: 'box' })
        if (!died && (typeof closedShelter === 'function' ? closedShelter(bxCritNe) : !!(bxCritNe && bxCritNe.detail && bxCritNe.detail.sealed))) {
          markSealedBurrow()
          return
        }
      }
      if (!died) {
        // W207 (w206-l3/s3@82.8m crimson_forest 0 picks, 382 blocks, 4 Hoglins at hp=8 -> neMobInCell skipped box
        // -> 8s open flee killed in the back by Hoglins): when carrying >=6 cover blocks and a melee foe was inside
        // our cell, run a short 4s breakaway flee and IMMEDIATELY seal shelter(box) once clear!
        if (neMobInCell && neCritBlocks >= 6 && !neOpenVolley) {
          log(`в Аду критически мало хп (${Math.round(state.health ?? 0)}) при враге в клетке (${sit.foes}) — короткий рывок (flee 4с) и коробка (box)`)
          await act('flee', { timeoutSeconds: 4, safeDist: 12 })
          if (!died && typeof sense === 'function') await sense()
          if (!died && !sit.inLava && dim() === 'the_nether') {
            const bxAfterFlee = await act('shelter', { mode: 'box' })
            if (!died && (typeof closedShelter === 'function' ? closedShelter(bxAfterFlee) : !!(bxAfterFlee && bxAfterFlee.detail && bxAfterFlee.detail.sealed))) {
              markSealedBurrow()
            }
          }
          return
        }
        log(`в Аду критически мало хп (${Math.round(state.health ?? 0)}) при врагах (${sit.foes}) — отрыв (flee), не refuge`)
        await act('flee', { timeoutSeconds: 8, safeDist: 16 })
      }
      return
    }
    log(`критически мало хп (${Math.round(state.health ?? 0)}) при врагах (${sit.foes}) — немедленно укрываюсь/ухожу`)
    const noFood = !have(FOOD) && !have(RAW)
    const hpNow = state.health ?? 20
    const crowded = sit.foes >= 3 || (dim() === 'the_nether' && sit.foes >= 2)
    // W30 (w29-l3-fullrun slot-3@31m): at hp<=8 surrounded by >=3 foes (or >=2 in Nether, e.g. 6 Piglins),
    // stay inside the healing box (stayIn:true) instead of breaking out on foot into the pack!
    // W146 (R2/s4: хп1, 3 врага — stayIn:true → refuge DIED внутри: запаса нет (еды нет, чем отхилить),
    // клетка не закрыта, box «клетка не закрывается целыми стенами» ×4). При хп<=2 и ~3 врагах НЕ давать
    // stayIn:true — сидеть в коробке, которая может не закрыться, смерть; вместо этого углубить и закрыть яму.
    // W147 (wiring #4): порог crowded≥3 слишком строг для hp≤2 — единственный hp≤2 случай W147
    // (r1/s2) имел 1 врага → crowded=false → critical не сработал, ветка не срабатывала. При хп≤2
    // любой удар смертелен, а бой/бегство на hp≤2 — лотерея: для critical достаточно ОДНОГО врага.
    const critical = hpNow <= 2 && sit.foes >= 1
    // Отдельный маркер решения critical ДО действия (старые строки «критически мало хп»
    // переиспользуются, само решение не детектировалось): хп, число врагов, crowded, итог.
    if (hpNow <= 2) {
      log(`critical-stayIn: хп≤2 (${hpNow}), врагов ${sit.foes}, crowded=${crowded} — ${critical ? 'critical: не stayIn, углубляю/закрываю яму' : 'не critical: stayIn/отход по обычному ценнику'}`)
    }
    const staySurrounded = !critical && (noFood || crowded)
    const r = await refugeRun(`мало хп (${Math.round(hpNow)}), врагов ${sit.foes}`, { minHp: 16, maxSeconds: 60, stayIn: staySurrounded })
    // W140 (P5): при критически малом хп не бежать в толпу врагов — если отход не удался, закрыться и
    // пережидать (ночь — до рассвета, день — пока враги сгорят на солнце/уйдут), а не бегство в скопление
    // (бегство на малом хп в толпу = смерть; стрелки ловят стрелы в спину).
    // W146: при critical (хп<=2) refuge без stayIn и запаса нет — не повторять box, углубить и закрыть яму.
    // W147 (W29-1a): если refuge УЖЕ закрылся (sealed box/яма) — не копать заново и не ждать повторно, а лишь
    // пометить закрытое убежище и остаться в нём (иначе repeat-box + wait-петля на hp≤2 с одним врагом).
    const refugeSealed = !!(r && r.detail && ((r.detail.box && r.detail.box.sealed === true) ||
      ((r.detail.how === 'box' || r.detail.how === 'коробка') && r.detail.box?.sealed !== false)))
    const refugeNoFood = !!(r && (r.code === 'NO_FOOD' || r.detail?.code === 'NO_FOOD'))
    // W158: fast reaction (<2s) when refuge fails on NO_FOOD at low HP without food — never mine stone_like in combat;
    // flee if unsealed so we don't stand still under hits.
    if (!died && refugeNoFood && !refugeSealed && !critical && !sit.inWater && !inSealedBurrow() &&
        have(FOOD) === 0 && have(RAW) === 0 && (sit.foes ?? 0) > 0) {
      await act('flee', { timeoutSeconds: 15 })
      return
    }
    if (!died && (sit.foes ?? 0) > 0 && (!r || critical)) {
      if (refugeSealed || sit.work?.sealed === true || (inSealedBurrow() && !openRoofUnsealed)) {
        markSealedBurrow()
        return
      }
      const sh = have(/_pickaxe$/) > 0 ? await act('shelter', { mode: 'enter', depth: 2 }) : await act('shelter', { mode: 'box' })
      if (died) return
      if (closedShelter(sh)) {
        markSealedBurrow()
        await sense()
        if (sit.work?.sealed === false && hpNow <= 4 && !died) {
          if (typeof resetSealedBurrow === 'function') resetSealedBurrow()
          await act('flee', { timeoutSeconds: 15 })
          return
        }
        log(`хп ${Math.round(hpNow)} при врагах — закрылся и пережидаю ${sit.night ? 'до рассвета' : 'солнце'}, не бегу в толпу`)
        await act('wait', { seconds: sit.night ? 20 : 12 })
        return
      }
    }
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
  // W167 (w166-l3-fullrun s3@38.2m: unarmored open melee fight vs hoglin -> chained 2nd hoglin hp 20->4 -> killed by Zombified Piglin):
  // in the Nether, do NOT open-field melee fight a Hoglin/Zoglin when unarmored/multi-foe/below 18 hp or when a Zombified Piglin
  // is within strike range (splash/aggro risk); burrow/seal or pillar instead!
  const fightOrder = (sit.fight && Array.isArray(sit.fight.order)) ? sit.fight.order : []
  const zPiglinNear = dim() === 'the_nether' && (first.name === 'zombified_piglin' ||
    fightOrder.some(o => o && o.name === 'zombified_piglin' && (o.dist ?? 99) <= 10))
  const armorNow = typeof armorPointsNow === 'function' ? armorPointsNow() : 0
  const riskyNetherHoglin = dim() === 'the_nether' && /^(hoglin|zoglin)$/.test(String(first.name || '')) &&
    (armorNow < 8 || (state.health ?? 20) < 18 || (sit.foes ?? 0) >= 2 || zPiglinNear)
  const zPiglinMeleeRisk = zPiglinNear && /^(hoglin|zoglin|piglin|piglin_brute|wither_skeleton|zombified_piglin)$/.test(String(first.name || ''))
  if ((riskyNetherHoglin || zPiglinMeleeRisk) && !died) {
    // W187 (w186-l3 s1@93.5m Ghast + zombified_piglin, #946): with <4 building blocks AND 0 pickaxes,
    // neither ne_burrow nor refugeRun(stayIn:true) can dig or box (NO_BLOCKS -> hp 14->3->0) — flee immediately!
    const coverBlocksNow = typeof have === 'function'
      ? have(/^(cobblestone|cobbled_deepslate|netherrack|blackstone|basalt|dirt|stone|andesite|diorite|granite|tuff|sandstone|gravel|soul_soil|soul_sand|magma_block)$|_planks$/)
      : 16
    const noBurrowTools = coverBlocksNow < 4 && (typeof have === 'function' ? have(/_pickaxe$/) === 0 : false)
    if (noBurrowTools) {
      log(`${first.name} в Аду без блоков (${coverBlocksNow}) и кирок — не зову ne_burrow/refuge(stayIn), сразу рву дистанцию (flee)`)
      await act('flee', { safeDist: 20, timeoutSeconds: 15 })
      return
    }
    const whyTxt = zPiglinNear ? `${first.name} рядом со свинозомби: в толщу` : `${first.name} в Аду без брони (хп ${Math.round(state.health ?? 0)}, врагов ${sit.foes}): в толщу`
    log(`${whyTxt} — открытый бой не принимаю`)
    const b = await act('ne_burrow', { why: whyTxt })
    if (died) return
    if (!b || b.status !== 'done' || b.detail?.sealed === false) {
      await refugeRun(whyTxt, { minHp: 16, maxSeconds: 60, stayIn: true })
    } else if (b.detail?.sealed === true) {
      markSealedBurrow()
    }
    return
  }
  if (dim() === 'the_nether' && /^(wither_skeleton|piglin_brute)$/.test(String(first.name || '')) && expectDmg >= (state.health ?? 20) - 6 && !died) {
    log(`${first.name} в Аду, хп ${Math.round(state.health ?? 0)}, ожидаю ~${Math.round(expectDmg)} урона в бою — в толщу, не открытый бой`)
    await act('ne_burrow', { why: `${first.name}: в толщу` })
    return
  }
  if (first.ranged && first.name !== 'witch' && shield && sit.armed && (state.health ?? 20) >= 5) {
    // W171 (w170-l3-fullrun s1@80..83m: 4x consecutive fight(shield:'always') vs unreachable Skeleton -> 0 swings, hp 17->10->2, shield broke -> DIED):
    // if a shielded ranged fight just stalled with 0 swings & 0 kills at this spot (<60s, <=16 bl.), disengage via flee
    // instead of absorbing minutes of chip damage until the shield breaks.
    const sameRangedSpot = !!state.pos && !!rangedStallPos &&
      gameClock.now() >= rangedStallAt && (gameClock.now() - rangedStallAt) < 60000 &&
      Math.hypot(state.pos.x - rangedStallPos.x, state.pos.z - rangedStallPos.z) <= 16
    if (sameRangedSpot && !died) {
      log(`стрелок (${first.name || 'ranged'}) недосягаем (взмахов 0 в этой точке) — рву дистанцию вместо повторного боя под щитом`)
      rangedStallAt = -Infinity
      rangedStallPos = null
      await act('flee', { timeoutSeconds: 15 })
      return
    }
    const hpBeforeRanged = state.health ?? 20
    const rangedRetreatHp = (!sit.surface && (sit.foes ?? 0) >= 2) ? 12 : 8
    const f = await fightOrLeave({ timeoutSeconds: 45, retreatAtHealth: rangedRetreatHp, shield: 'always' })
    const fd = (f && f.detail) || {}
    const noKill = !(fd.killed || (Array.isArray(fd.kills) ? fd.kills.length > 0 : !!fd.kills))
    const rangedSwings = Number(fd.swings ?? 0)
    const rangedLanded = fd.landed !== undefined ? Number(fd.landed) : (fd.hits !== undefined ? Number(fd.hits) : null)
    const rangedNoHits = rangedSwings === 0 || (rangedLanded === 0 && rangedSwings <= 2)
    const rangedTac = f?.status === 'interrupted' || f?.code === 'TACTICAL'
    const hpAfterRanged = state.health ?? 20
    const zeroSwingDamaged = !died && noKill && rangedNoHits && hpAfterRanged <= hpBeforeRanged - 4
    if (!died && noKill && rangedNoHits && state.pos && (hpAfterRanged < hpBeforeRanged || f?.status === 'done' || rangedTac)) {
      rangedStallAt = gameClock.now()
      rangedStallPos = { x: state.pos.x, z: state.pos.z }
      // W189 (w188-l3 s4@81.8m) + W191 (w190-l3 s3@47.7m: fight(shield:'always') interrupted by TACTICAL with
      // 0 swings then 1 swing/0 hits dropping hp 20->16 -> never sealed box -> DIED): when a shielded fight takes
      // >=4 damage with 0 hits landed & 0 kills underground with blocks, seal a fast box immediately before fleeing/resting!
      const boxBlocksRanged = typeof have === 'function'
        ? have(/^(cobblestone|cobbled_deepslate|dirt|netherrack|blackstone|stone|andesite|diorite|granite|tuff|sandstone)$|_planks$/)
        : 0
      if (zeroSwingDamaged && !sit.surface && boxBlocksRanged >= 6) {
        log(`бой со стрелком (${first.name || 'ranged'}) дал ${rangedSwings} взмахов (0 попаданий) и урон (${Math.round(hpBeforeRanged)}→${Math.round(hpAfterRanged)}) — закрываюсь коробкой (box)`)
        const bx = await act('shelter', { mode: 'box' })
        if (!died && (typeof closedShelter === 'function' ? closedShelter(bx) : !!(bx && bx.detail && bx.detail.sealed))) {
          markSealedBurrow()
          return
        }
      }
      if (hpAfterRanged <= 10 || zeroSwingDamaged) {
        log(`бой со стрелком (${first.name || 'ranged'}) дал ${rangedSwings} взмахов (0 попаданий) и просел до хп ${Math.round(hpAfterRanged)} — сразу рву дистанцию`)
        await act('flee', { timeoutSeconds: 15 })
      }
    }
    return f
  }
  // W201 (w200-l3/s3@7.0m Witch on y=22: fight:TACTICAL -> flee:DIED):
  // in an early unarmored cave (or wounded/unshielded), charging a Witch in melee catches Poison + Instant Damage!
  // Immediately break line-of-sight with fast shelter(box) (when >=6 blocks & cell clear) or flee(15), NEVER fight!
  const witchThreat = dim() === 'overworld' && (
    first.name === 'witch' ||
    fightOrder.some(o => o && o.name === 'witch' && (o.dist ?? 99) <= 12)
  ) && (!sit.surface || armorNow < 6 || (state.health ?? 20) <= 14 || !shield)
  if (witchThreat && !died) {
    const witchBlocks = typeof have === 'function'
      ? have(/^(cobblestone|cobbled_deepslate|dirt|netherrack|blackstone|stone|andesite|diorite|granite|tuff|sandstone)$|_planks$/)
      : 0
    const witchMobInCell = (!first.ranged && Number.isFinite(first.dist) && first.dist <= 1.9) ||
      fightOrder.some(o => o && !o.ranged && Number.isFinite(o.dist) && o.dist <= 1.9)
    if (!sit.inWater && witchBlocks >= 6 && !witchMobInCell && (!sit.surface || (state.health ?? 20) <= 14)) {
      log(`ведьма${sit.surface ? '' : ' в пещере'} (броня ${armorNow}, хп ${Math.round(state.health ?? 0)}) — рву линию видимости коробкой (box), в лоб не дерусь`)
      const bxW = await act('shelter', { mode: 'box' })
      if (died) return
      if (typeof closedShelter === 'function' ? closedShelter(bxW) : !!(bxW && bxW.detail && bxW.detail.sealed)) {
        markSealedBurrow()
        return
      }
    }
    log(`ведьма${sit.surface ? '' : ' в пещере'} (броня ${armorNow}, хп ${Math.round(state.health ?? 0)}) — в лоб не дерусь, рву дистанцию (flee)`)
    await act('flee', { timeoutSeconds: 15 })
    return
  }
  // W24 (w23-l2-ow slot-4) + W206 (w205-l3/s3,s4 cave Skeleton hp<=12): подземный лучник (скелет) без щита —
  // при hp<=12 и >=6 блоках на свободной клетке сначала мгновенная коробка (box) до refuge/flee;
  // вплотную (<=5 бл., хп >=12, с мечом) — добить, иначе сразу укрытие (refugeRun), чтобы разорвать линию огня.
  if (first.ranged && first.name !== 'witch' && !shield && !sit.surface && !sit.inWater && dim() === 'overworld') {
    const caveBoxRangedBlocks = typeof have === 'function'
      ? have(/^(cobblestone|cobbled_deepslate|stone|dirt|tuff|andesite|diorite|granite|netherrack|blackstone|sandstone)$|_planks$/)
      : 0
    const caveBoxRangedMobInCell = fightOrder.some(o => o && !o.ranged && Number.isFinite(o.dist) && o.dist <= 1.9)
    if ((state.health ?? 20) <= 12 && caveBoxRangedBlocks >= 6 && !caveBoxRangedMobInCell) {
      log(`лучник (${first.name || 'ranged'}) в пещере при хп ${Math.round(state.health ?? 0)} — быстрая коробка (box) до refuge`)
      const bxR = await act('shelter', { mode: 'box' })
      if (died) return
      if (typeof closedShelter === 'function' ? closedShelter(bxR) : !!(bxR && bxR.detail && bxR.detail.sealed)) {
        markSealedBurrow()
        return
      }
    }
    if (sit.armed && (state.health ?? 20) >= 12 && (first.dist ?? 99) <= 5 && sit.verdict !== 'уходить') {
      const f = await fightOrLeave({ timeoutSeconds: 30, retreatAtHealth: 8 })
      return f
    }
    await refugeRun(`лучник (${first.name || 'ranged'}) под землёй без щита`, { minHp: 16, maxSeconds: 60 })
    return
  }
  // W168 + W177 + W199 (w198-l3/s4@50.5m y=-54: CAST_UNSAFE creeper 11.5 bl. away ran blind flee(15) into cave
  // zombies dropping hp 20->3 -> DIED): only treat Creeper as immediate flee threat when <=10 bl. (or swelling;
  // preserves W178-1 at dist=8.5), AND if underground flee drops heavy HP (hp<=8 or >=8 drop), seal shelter(box)!
  const creeperThreat = dim() === 'overworld' && (
    (first.name === 'creeper' && (!!first.swelling || (first.dist ?? 0) <= 10)) ||
    fightOrder.some(o => o && o.name === 'creeper' && (o.dist ?? 99) <= 7)
  )
  const creeperUnsafe = creeperThreat && (!sit.surface || ((state.health ?? 20) <= 14 && !shield && armorNow < 6))
  if (creeperUnsafe && !died) {
    log(`крипер${sit.surface ? '' : ' под землёй'} (${first.name === 'creeper' ? `${first.dist ?? '?'} бл.` : 'рядом ≤7 бл.'}) — ближний бой не принимаю, рву дистанцию`)
    const hpBeforeCr = state.health ?? 20
    const cf = await act('flee', { timeoutSeconds: 15 })
    const cfTac = cf?.status === 'interrupted' || cf?.code === 'TACTICAL'
    if (!died && cfTac && !sit.surface && !sit.inWater) {
      if (typeof sense === 'function') await sense()
      const crOrderNow = (sit.fight && Array.isArray(sit.fight.order)) ? sit.fight.order : []
      const crStillClose = !died && (
        (sit.first?.name === 'creeper' && (sit.first.dist ?? 99) <= 6) ||
        crOrderNow.some(o => o && o.name === 'creeper' && (o.dist ?? 99) <= 6)
      )
      // W197 (w196-l3/s4@22.2m Creeper 2 bl.): if flee was TACTICAL-interrupted at full HP with Creeper STILL <=6 bl.,
      // keep breaking distance instead of returning to tunnel() in its face!
      if (crStillClose && (state.health ?? 20) > hpBeforeCr - 3 && (state.health ?? 20) > 12) {
        log('после flee:TACTICAL крипер всё ещё ≤6 бл. — продолжаю разрыв дистанции, не возвращаюсь к штреку')
        await act('flee', { timeoutSeconds: 15 })
      }
    }
    const heavyFleeDmg = !died && !sit.surface && !sit.inWater &&
      ((state.health ?? 20) <= 8 || (hpBeforeCr - (state.health ?? 20)) >= 8)
    if (heavyFleeDmg && !cfTac && !cf?.detail?.cornered) {
      if (typeof sense === 'function') await sense()
      const crBlocks = typeof have === 'function'
        ? have(/^(cobblestone|cobbled_deepslate|dirt|netherrack|blackstone|stone|andesite|diorite|granite|tuff|sandstone)$|_planks$/)
        : 0
      const crOrdAfter = (sit.fight && Array.isArray(sit.fight.order)) ? sit.fight.order : []
      const mobCloseCr = (Number.isFinite(sit.first?.dist) && sit.first.dist <= 1.9) ||
        crOrdAfter.some(o => o && Number.isFinite(o.dist) && o.dist <= 1.9)
      if (!died && !sit.inWater && crBlocks >= 6 && !mobCloseCr) {
        log(`после побега от крипера тяжёлый урон (${Math.round(hpBeforeCr)}→${Math.round(state.health ?? 0)}) — срочно закрываюсь коробкой (box)`)
        const bxCrDmg = await act('shelter', { mode: 'box' })
        if (!died && (typeof closedShelter === 'function' ? closedShelter(bxCrDmg) : !!(bxCrDmg && bxCrDmg.detail && bxCrDmg.detail.sealed))) {
          markSealedBurrow()
          return
        }
      }
      if (!died) await refugeRun('тяжёлый урон при побеге от крипера в пещере', { minHp: 18, maxSeconds: 30, stayIn: true })
      return
    }
    if (!died && (cf?.detail?.cornered || (!sit.surface && !sit.inWater && cfTac && ((state.health ?? 20) <= hpBeforeCr - 3 || (state.health ?? 20) <= 12)))) {
      await refugeRun('крипер в узком штреке — заслон/укрытие', { minHp: 18, maxSeconds: 30, stayIn: true })
    }
    return
  }
  // W184 (w183-l3 s2@11.1m: Drowned in flooded iron cave -> answerThreat launched open melee fight(45) ->
  // 0 swings in 7s, hp 20->15 -> killed by Drowned): NEVER melee-chase a Drowned underground (flooded-cave water/trident hazard) — flee!
  // Preserves dry-surface fight vs visible Drowned (campaign-guards.test.ts:405).
  const drownedThreat = dim() === 'overworld' && !sit.surface && (
    first.name === 'drowned' ||
    fightOrder.some(o => o && o.name === 'drowned' && (o.dist ?? 99) <= 10)
  )
  if (drownedThreat && !died) {
    log(`утопленник (${first.name === 'drowned' ? `${first.dist ?? '?'} бл.` : 'рядом ≤10 бл.'}) — ближний бой у воды не принимаю, рву дистанцию`)
    await act('flee', { timeoutSeconds: 15 })
    return
  }
  // W170 (w169-l3-fullrun s3@52.2m at y=-54: hp=12, armor=0, foes=3 cave zombies -> open melee fight -> DIED 12->0):
  // underground without armor (armor<6) and already wounded (hp<=12) against >=2 foes, box/pillar/refuge to heal
  // instead of taking an open melee brawl in a narrow tunnel!
  const undergroundOutnumberedWounded = dim() === 'overworld' && !sit.surface && !sit.inWater &&
    armorNow < 6 && (state.health ?? 20) <= 12 &&
    ((sit.foes ?? 0) >= 2 || fightOrder.filter(o => o && (o.dist ?? 99) <= 12).length >= 2)
  if (undergroundOutnumberedWounded && !died) {
    const foeCount = Math.max(sit.foes ?? 0, fightOrder.filter(o => o && (o.dist ?? 99) <= 12).length)
    // W201 (w200-l3/s4@18.2m Zombie on y=25: hp=11, armor=0, 3 foes, 264 blocks -> open refuge got CORNERED hp 11->5->2):
    // seal instant 0.4s shelter(box) FIRST when carrying >=6 blocks & cell is clear instead of open refuge!
    const caveBoxBlocks = typeof have === 'function'
      ? have(/^(cobblestone|cobbled_deepslate|dirt|netherrack|blackstone|stone|andesite|diorite|granite|tuff|sandstone)$|_planks$/)
      : 0
    const caveMobInCell = (!first.ranged && Number.isFinite(first.dist) && first.dist <= 1.9) ||
      fightOrder.some(o => o && !o.ranged && Number.isFinite(o.dist) && o.dist <= 1.9)
    if (caveBoxBlocks >= 6 && !caveMobInCell) {
      log(`под землёй без брони (броня ${armorNow}, хп ${Math.round(state.health ?? 0)}) против ${foeCount} врагов — ставлю быструю коробку (box), не открытый refuge`)
      const bxCave = await act('shelter', { mode: 'box' })
      if (died) return
      if (typeof closedShelter === 'function' ? closedShelter(bxCave) : !!(bxCave && bxCave.detail && bxCave.detail.sealed)) {
        markSealedBurrow()
        return
      }
    }
    log(`под землёй без брони (броня ${armorNow}, хп ${Math.round(state.health ?? 0)}) против ${foeCount} врагов — в укрытие, не открытый бой`)
    await refugeRun(`под землёй без брони против ${foeCount} врагов, хп ${Math.round(state.health ?? 0)}`, { minHp: 18, maxSeconds: 60, stayIn: !caveMobInCell })
    return
  }
  if (sit.armed && (state.health ?? 20) >= 10 && sit.verdict !== 'уходить') {
    const hpBeforeFirstFight = state.health ?? 20
    const f = await fightOrLeave({ timeoutSeconds: 45, retreatAtHealth: 7 })
    const fd = (f && f.detail) || {}
    const firstKills = Array.isArray(fd.kills) ? fd.kills.length : Number(fd.kills || fd.killed || 0)
    if (firstKills) log(`отбился: ${JSON.stringify(fd.kills || fd.killed)}`)
    // W187 + W192 (w191-l3 s4@9.5m Zombie at y=44: 1st fight did 1 swing / 0 hits, then chain loop
    // ran a 2nd fight into 5 cave zombies -> hp 19->12->9->3->0): when a melee fight lands 0 hits
    // and 0 kills (>=2 swings, or >=1 swing with >=4 hp drop or underground), NEVER chain another fight — flee!
    const firstSwings = Number(fd.swings ?? 0)
    const firstLanded = fd.landed !== undefined ? Number(fd.landed) : (fd.hits !== undefined ? Number(fd.hits) : null)
    // W202 (w201-l3/s3@5.1m y=48: fight refused "нет запаса еды" -> fled -> answerThreat fell into "после боя рядом ещё 2"
    // open refuge(120s) hp 17->0 DIED): when fightOrLeave refused combat (0 swings, 0 kills), NEVER enter post-fight chain!
    const fightRefusedRe = typeof FIGHT_REFUSED !== 'undefined' ? FIGHT_REFUSED : /нечем восстановить|запаса еды|сытость не позволяет|запас здоровья меньше|бросил бой|ни одного удара/i
    if (!f || (firstSwings === 0 && !firstKills && fightRefusedRe.test(String(fd.stopped || '')))) return
    const firstHpDrop = hpBeforeFirstFight - (state.health ?? 20)
    const zeroHitWhiff = firstLanded === 0 && (firstSwings >= 2 || (firstSwings >= 1 && (firstHpDrop >= 4 || !sit.surface)))
    if (!died && !firstKills && zeroHitWhiff) {
      log(`бой без попаданий (взмахов ${firstSwings}, попаданий 0, урон ${Math.max(0, Math.round(firstHpDrop))}) — повторный бой не начинаю, рву дистанцию (flee)`)
      await act('flee', { timeoutSeconds: 15 })
      return
    }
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
        const NETHER_HARD_NO_CHAIN = /^(hoglin|zoglin|blaze|ghast|zombified_piglin)$/
        const chainExpectDmg = (Number.isFinite(sit.fight?.expectedDamage) ? sit.fight.expectedDamage : left[0].name === 'piglin_brute' ? 19 : 8) + (left[0].name === 'wither_skeleton' ? 4 : 0)
        const netherNoChain = dim() === 'the_nether' && (
          left.some(o => NETHER_HARD_NO_CHAIN.test(String(o.name || ''))) ||
          (left.some(o => /^(piglin_brute|wither_skeleton)$/.test(String(o.name || ''))) && chainExpectDmg >= hp - 6) ||
          ((sit.fight && Array.isArray(sit.fight.order)) && sit.fight.order.some(o => o && o.name === 'zombified_piglin' && (o.dist ?? 99) <= 10))
        )
        if (netherNoChain) {
          log(`после боя в Аду рядом ещё ${left[0].name} — цепочку боя не продолжаю, ухожу в толщу`)
          const b = await act('ne_burrow', { why: `после боя в Аду рядом ${left[0].name}: в толщу` })
          if (died) break
          if (!b || b.status !== 'done' || b.detail?.sealed === false) {
            await refugeRun(`после боя в Аду рядом ${left[0].name}, хп ${Math.round(hp)}`, { minHp: 20, maxSeconds: 60, stayIn: true })
          } else if (b.detail?.sealed === true) {
            markSealedBurrow()
          }
          break
        }
        if (sit.armed && hp >= 12 && !left.some(o => o.name === 'drowned' || o.swelling)) {
          log(`после боя рядом ещё ${left[0].name} — и его`)
          const f2 = await fightOrLeave({ timeoutSeconds: 30, retreatAtHealth: 7 })
          if (!(f2 && f2.detail && (f2.detail.kills || f2.detail.killed))) break
        } else { await refugeRun(`после боя рядом ${left[0].name}, хп ${Math.round(hp)}`, { minHp: 20 }); break }
      }
    }
    return
  }
  if ((state.health ?? 20) < 16) {
    // W169 (w168-l3-fullrun s4@31.8m): at hp<=10 or under an active ranged shooter without shield,
    // NEVER stand still eating in the open before refugeRun (dropped hp 9->4 under Skeleton) — refuge eats inside cover!
    const rangedExposed = !shield && (first.ranged || fightOrder.some(o => o && o.ranged))
    const safePreRefugeEat = (sit.foes ?? 0) === 0 || ((state.health ?? 20) > 10 && !rangedExposed)
    if (safePreRefugeEat && (state.food ?? 20) < 18 && have(FOOD)) { await eatTo(18); await sense() }
    await refugeRun(`враги ${sit.foes}, хп ${Math.round(state.health ?? 0)}`); return
  }
  if (process.env.ND_CROWD_REFUGE !== '0' && sit.verdict === 'уходить') { await refugeRun(`враги ${sit.foes} не по силам`, { minHp: 20 }); return }
  const f = await act('flee', { timeoutSeconds: 40 })
  if (f.detail && f.detail.cornered && sit.armed) await act('fight', { timeoutSeconds: 40, retreatAtHealth: 4 })
}

const FIGHT_REFUSED = /размена|сытость не позволяет|запаса еды|нечем восстановить|не переживу|опасность под ногами|бросил бой/
async function fightOrLeave (params) {
  const flBlocksNow = () => typeof have === 'function'
    ? have(/^(cobblestone|cobbled_deepslate|dirt|netherrack|blackstone|stone|andesite|diorite|granite|tuff|sandstone|basalt|polished_basalt|nether_bricks|polished_blackstone_bricks|cracked_polished_blackstone_bricks)$|_planks$/)
    : 0
  const flMobInCellNow = () => {
    const flOrd = (sit.fight && Array.isArray(sit.fight.order)) ? sit.fight.order : []
    const flFirst = (sit.fight && sit.fight.first) || sit.first || {}
    return (!flFirst.ranged && Number.isFinite(flFirst.dist) && flFirst.dist <= 1.9) ||
      flOrd.some(o => o && !o.ranged && Number.isFinite(o.dist) && o.dist <= 1.9)
  }
  if ((state.food ?? 20) < 18 && have(FOOD)) {
    if ((state.health ?? 20) < 8) {
      if (dim() === 'the_nether' && !sit.inLava) {
        if (flBlocksNow() >= 6 && !flMobInCellNow()) {
          const bxPre = await act('shelter', { mode: 'box' })
          if (!died && (typeof closedShelter === 'function' ? closedShelter(bxPre) : !!(bxPre && bxPre.detail && bxPre.detail.sealed))) {
            markSealedBurrow()
            return null
          }
        }
        if (!died) await act('flee', { timeoutSeconds: 10, safeDist: 16 })
        return null
      }
      await refugeRun(`сытость ${state.food ?? '?'} — бой не примут, хп ${Math.round(state.health ?? 0)}`); return null
    }
    await eatTo(18)
  }
  if (died || state.tactics?.owner && defenseOwnsBody()) return null
  const f = await act('fight', params)
  const d = (f && f.detail) || {}
  const refused = f && f.status === 'done' && !(d.swings > 0) && !(d.kills && d.kills.length) && FIGHT_REFUSED.test(String(d.stopped || ''))
  if (!refused || died) return f
  log(`бой не принят (${String(d.stopped).slice(0, 60)}) — ухожу, а не стою`)
  // W180 (w179-l3 s2@150m NO_FOOD=32 & s3@17m): if fight refused for lack of food/heal at 0 food and food<18,
  // NEVER recurse into refugeRun('бой не принят') (returns NO_FOOD in 0s -> afterRefuge -> fightOrLeave x32) — flee!
  // W184 (w183-l3 s2@11.1m): if fight bailed with 0 hits landed ("бросил бой") while hp>=12 (unreachable/trident Drowned),
  // flee immediately instead of standing in refugeRun on a flooded cave ledge!
  const noHealRefusal = /нечем восстановить|запаса еды|сытость не позволяет/.test(String(d.stopped || '')) &&
    (typeof have === 'function' ? (!have(FOOD) && !have(RAW)) : true) && (state.food ?? 20) < 18
  const noHitBail = /бросил бой|ни одного удара/i.test(String(d.stopped || '')) && (state.health ?? 20) >= 12
  // W202 (w201-l25/s2@9.3m Ghast: fight refused "запас здоровья меньше ближайшего размена" -> open refugeRun CORNERED DIED):
  // in the Nether, NEVER call open refugeRun("бой не принят") — seal fast shelter(box) if >=6 blocks & cell clear, else flee!
  if (dim() === 'the_nether' && !sit.inLava) {
    if (!noHealRefusal && flBlocksNow() >= 6 && !flMobInCellNow()) {
      log(`бой не принят в Аду (хп ${Math.round(state.health ?? 0)}) — ставлю быструю коробку (box), не открытый refuge`)
      const bxNeFl = await act('shelter', { mode: 'box' })
      if (!died && (typeof closedShelter === 'function' ? closedShelter(bxNeFl) : !!(bxNeFl && bxNeFl.detail && bxNeFl.detail.sealed))) {
        markSealedBurrow()
        return f
      }
    }
    if (!died) await act('flee', { timeoutSeconds: 10, safeDist: 16 })
    return f
  }
  // W199 + W202 (w198-l3/s3@66.6m y=-51; w201-l3/s3@5.1m y=48): underground in OW with >=6 blocks & clear cell,
  // on noHealRefusal (or refused at hp<=14), seal fast 0.4s shelter(box) first instead of blind open flee / 78s refuge!
  if (dim() === 'overworld' && !sit.surface && !sit.inWater && (noHealRefusal || (state.health ?? 20) <= 14)) {
    if (flBlocksNow() >= 6 && !flMobInCellNow()) {
      log(`бой не принят в пещере (y ${Math.round(y())}, хп ${Math.round(state.health ?? 0)}) — закрываюсь коробкой (box) вместо открытого отхода`)
      const bxDeep = await act('shelter', { mode: 'box' })
      if (!died && (typeof closedShelter === 'function' ? closedShelter(bxDeep) : !!(bxDeep && bxDeep.detail && bxDeep.detail.sealed))) {
        markSealedBurrow()
        return f
      }
    }
    if (!died) await act('flee', { timeoutSeconds: 15 })
    return f
  }
  if ((state.health ?? 20) < 16 && !noHealRefusal && !noHitBail) await refugeRun('бой не принят')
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
  if ((leaveWater as any)._dryFails) (leaveWater as any)._dryFails.clear()
  if ((leaveWater as any)._handSurfAt) (leaveWater as any)._handSurfAt.clear()
}
async function leaveWater () {
  const dryFails: Map<string, { t: number; tries: number }> = (leaveWater as any)._dryFails || ((leaveWater as any)._dryFails = new Map())
  const handSurfAt: Map<string, number> = (leaveWater as any)._handSurfAt || ((leaveWater as any)._handSurfAt = new Map())
  await sense()
  // W181 (w180-l3 s2@32.4m: portal(cast) interrupted by lava damage at (37,-50,-106), threat=4 ->
  // leaveWater ran criticalAirUnderground tunnel(up, 3) while standing in lava -> hp 16->0 DIED):
  // NEVER run water-exit / tunnel(up) while in lava — escape_fire FIRST!
  if (sit.inLava) {
    log('в лаве (не вода) — сначала escape_fire, а не выход из воды / tunnel(up)')
    await act('escape_fire')
    await sense()
    if (sit.inLava || !sit.inWater) return !sit.inWater
  }
  if (!sit.inWater) { undergroundShoreFail = null; dryFails.clear(); return true }
  // W154 (#7, W153 Drowned ×2 — r1/s3 затопленная нора hp2→0, r2/s3 у воды): при hp ≤ 4 в воде медленный берег
  // (refuge shore 8–25 с) и длинный surface (25 с) не успевают — утопление при пустом воздухе ~1 хп/с, хп 2 —
  // одно попадание от смерти. Немедленный выход: всплытие + столб вверх (surface preferPillar), не берег и не
  // pathfinding; столб вверх (tunnel up) как запасной ход. Не оставаться в воде при hp 2.
  // W176 (w175-l3 s1@91.6m: hp=5 in water under Drowned -> slow refuge(shore) + goto -> TACTICAL DIED):
  // also trigger immediate upward pillar escape at hp<=6 when actively threatened (foes>0 or threatLevel>=2)!
  const waterThreatNow = (sit.foes ?? 0) > 0 || (state.tactics?.threatLevel ?? 0) >= 2
  if (((state.health ?? 20) <= 4 || ((state.health ?? 20) <= 6 && waterThreatNow)) && !died) {
    log(`в воде при хп ${Math.round(state.health ?? 20)} — немедленный выход всплытием + столбом, не медленный берег`)
    const targetSurfY = y() >= 48 ? Math.max(64, Math.round(y() + 6)) : Math.round(y() + 6)
    const surf = await act('surface', { targetY: targetSurfY, timeoutSeconds: 12, preferPillar: true })
    await sense()
    if (!sit.inWater) { undergroundShoreFail = null; return true }
    const hasPickEarly = typeof have === 'function'
      ? have(/_pickaxe$/) > 0
      : (!state?.inventory || Object.entries(state.inventory).some(([k, v]) => /_pickaxe$/.test(k) && Number(v) > 0))
    if (hasPickEarly) {
      const up = await act('tunnel', { direction: 'up', length: 4, timeoutSeconds: 12 })
      await sense()
      if (!sit.inWater) { undergroundShoreFail = null; return true }
    }
    // Не вышло — падаю в обычный выход (берег/сухой выступ/бок из-под воды)
  }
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
    // W177 (w176-l3 s4@67.7m: submerged at (37,50,203) under cave ceiling with threatLevel=3 critical air ->
    // refuge(shore, 8s) burned 13.6s underwater (hp 20->16), then surface died before start):
    // under a flooded cave ceiling with critical-air/water-emergency threat (threatLevel>=3 or oxygen<=6),
    // skip refuge(shore) completely and immediately carve an upward air pocket (tunnel up 3) or pillar out!
    const criticalAirUnderground = undergroundWater && !sit.surface && !sit.inLava && sit.inWater && (
      (typeof state.oxygen === 'number' && state.oxygen <= 8) ||
      ((state.tactics?.threatLevel ?? 0) >= 3 && !(sit.onFire || state.onFire))
    )
    let shoreRes: any = null
    if (!recentShoreFail && !criticalAirUnderground) {
      if (process.env.ND_REFUGE_SHORE !== '0') {
        shoreRes = await act('refuge', { shore: true, minHp: 16, maxSeconds: undergroundWater ? 8 : 25, why: 'из воды на берег' })
      } else {
        shoreRes = await act('surface', { targetY: y() + 2, timeoutSeconds: 20, preferPillar: undergroundWater })
      }
      await sense()
    } else if (criticalAirUnderground && !died) {
      // W186 (w185-l3 s1@4.2m drowned at (15,59,11) with hp=20, wooden_pickaxe): at shallow depth (y >= 58,
      // <=4 bl. under sea level) or with only wooden_pickaxe (5x underwater * 5x floating penalty -> 15-28s/block),
      // tunnel(up) drowns the bot before breaking 1 block! Use TACTICAL-immune unstuck to swim out to open air;
      // keep tunnel(up, 3) for deep caves (y < 58) with stone/iron/diamond pickaxe (W177-2, W182-2).
      const hasFastPickAir = typeof have === 'function'
        ? have(/^(stone|iron|diamond|netherite)_pickaxe$/) > 0
        : (!state?.inventory || Object.entries(state.inventory).some(([k, v]) => /^(stone|iron|diamond|netherite)_pickaxe$/.test(k) && Number(v) > 0))
      // W193 (w192-l3/s3@50.3m drowned at (192,55,-284) with hp=20, stone_pickaxe×4, roof=true, floor=false):
      // near sea level (y >= 54, <=8 bl. under surface) skip 25x-penalized underwater ceiling dig and immediately
      // run TACTICAL-immune unstuck / refuge(shore); for deeper caves (y < 54: W177-2 y=50, W182-2/W186-1 y=45)
      // keep tunnel(up, 3) WITH immediate unstuck -> refuge(shore) fallback if tunnel(up) fails or is aborted!
      const canDigCeilingAir = hasFastPickAir && y() < 54 && sit.work?.roof
      if (canDigCeilingAir && !sit.inLava && sit.inWater) {
        log(`критический воздух под потолком в воде (y ${Math.round(y())}, threat ${state.tactics?.threatLevel ?? 0}) — без refuge(shore), сразу воздушный карман вверх`)
        const tAir = await act('tunnel', { direction: 'up', length: 3, timeoutSeconds: 12 })
        await sense()
        const tAirFail = tAir?.status === 'interrupted' || tAir?.code === 'TACTICAL' || !!tAir?.detail?.stopped || !!tAir?.error
        if (tAirFail && sit.inWater && !died && !sit.inLava) {
          log(`под водой в пещере (y ${Math.round(y())}): tunnel(up) не вывел из воды — сразу unstuck / воздушный карман`)
          const uFb = await act('unstuck', {})
          await sense()
          if (sit.inWater && !died && !sit.inLava && (uFb?.status === 'interrupted' || uFb?.code === 'TACTICAL') && process.env.ND_REFUGE_SHORE !== '0') {
            shoreRes = await act('refuge', { shore: true, minHp: 16, maxSeconds: 8, why: 'под водой: tunnel/unstuck прерваны — воздушный карман' })
            await sense()
          }
        }
      } else if (!sit.inLava && sit.inWater) {
        log(`критический воздух в мелкой воде / без быстрой кирки (y ${Math.round(y())}, threat ${state.tactics?.threatLevel ?? 0}) — не копаю потолок, сразу физический выход unstuck к воздуху`)
        const uRes = await act('unstuck', {})
        await sense()
        // W191 (w190-l3/s4@47.0m drowned at y=32 with stone_pickaxe×5 & iron_pickaxe×1, roof=false):
        // if unstuck is aborted by TACTICAL in deep underwater cave (y<58) with fast pickaxe, immediately call
        // TACTICAL-immune refuge({ shore: true, maxSeconds: 8 }) to carve a 3.8s wall-alcove air pocket instead
        // of burning remaining HP on TACTICAL-aborted surface + tunnel(up)!
        const uTac = uRes?.status === 'interrupted' || uRes?.code === 'TACTICAL'
        if (uTac && sit.inWater && !died && !sit.inLava && hasFastPickAir && y() < 58 && process.env.ND_REFUGE_SHORE !== '0') {
          log(`под водой в пещере (y ${Math.round(y())}): unstuck прерван тактикой — копаю воздушный карман через refuge(shore)`)
          shoreRes = await act('refuge', { shore: true, minHp: 16, maxSeconds: 8, why: 'под водой: unstuck прерван тактикой — воздушный карман' })
          await sense()
        }
      }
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
      const dryCellKey = state.pos && dry
        ? `${Math.round(state.pos.x / 2)},${Math.round(state.pos.y / 2)},${Math.round(state.pos.z / 2)}->${dry.x},${dry.y},${dry.z}`
        : ''
      const dryFailEntry = dryCellKey ? dryFails.get(dryCellKey) : undefined
      const dryAlreadyFailed = !!dryFailEntry && dryFailEntry.tries >= 2 && (nowMs - dryFailEntry.t) < 90000
      if (dry && !died && !dryAlreadyFailed) {
        // W204 (w203-l3/s1@12.7m Drowned in deep flooded cave y=19: goto(25s) to dry ledge aborted TACTICAL hp 20->2
        // before unstuck): when deep underground (y<54) with active water foes (Drowned!), run TACTICAL-immune unstuck
        // FIRST before slow dry-ledge goto, and cap hostile-cave goto timeout to 15s (protected by observe.ts W204)!
        const deepHostileWater = y() < 54 && ((sit.foes ?? 0) > 0 || (state.tactics?.threatLevel ?? 0) >= 2)
        if (deepHostileWater && !died) {
          log(`под землёй в воде с врагом (y ${Math.round(y())}, врагов ${sit.foes ?? 0}) — сначала unstuck до долгого goto на выступ`)
          await act('unstuck')
          await sense()
          if (!sit.inWater || died) {
            if (!sit.inWater && (sit.surface || y() >= 62)) undergroundShoreFail = null
            return !sit.inWater
          }
        }
        const dryHigh = dry.y > y() + 4
        log(`под землёй в воде: сухой выступ ${dry.x},${dry.y},${dry.z}${dryHigh ? ' (выше свода)' : ''} — плыву туда (goto surface:false)`)
        // W137/s14 (колодец (14,59,-1) → край (14,67,-2)): 15 s на край в 8 бл. выше прошли лишь 6 из 8
        // блоков («до цели ещё 2 блоков»), goto timeout → столб вверх → 4 мокрых дрейфа → 46 мин осцилляции.
        // Вертикальному плаванию даю 30 s и один повтор, пока первый заход реально двигался к краю.
        const goalTimeout = deepHostileWater ? 15 : (dryHigh ? 30 : 25)
        const distTo = (p: any) => (p ? Math.hypot(p.x - dry.x, p.y - dry.y, p.z - dry.z) : Infinity)
        const beforeGoto = state.pos ? { x: state.pos.x, y: state.pos.y, z: state.pos.z } : null
        const gRes = await act('goto', { x: dry.x, y: dry.y, z: dry.z, range: 1, surface: false, timeoutSeconds: goalTimeout })
        gotoTactical = gRes?.status === 'interrupted' || gRes?.code === 'TACTICAL'
        await sense()
        if (!sit.inWater) {
          if (sit.surface || y() >= 62) undergroundShoreFail = null
          dryFails.clear()
          return true
        }
        if (!gotoTactical && beforeGoto && state.pos && distTo(state.pos) < distTo(beforeGoto) - 0.4) {
          log(`под землёй в воде: подошёл к краю (осталось ~${distTo(state.pos).toFixed(1)} бл.) — повторяю goto (${goalTimeout} s)`)
          const g2 = await act('goto', { x: dry.x, y: dry.y, z: dry.z, range: 1, surface: false, timeoutSeconds: goalTimeout })
          gotoTactical = g2?.status === 'interrupted' || g2?.code === 'TACTICAL'
          await sense()
          if (!sit.inWater) {
            if (sit.surface || y() >= 62) undergroundShoreFail = null
            dryFails.clear()
            return true
          }
        }
        // W163 (w162-l3-fullrun s1@54..150m): remember failed / repeated zero-progress dry ledges from this cell
        // so we never spin 400x on the same unreachable ledge (91,63,18), while still allowing 1 retry after a
        // non-failing done goto (W17-3b).
        const gotoExplicitFail = gRes?.status === 'failed' || /не дошёл|No path|NO_PATH/i.test(String(gRes?.error || gRes?.detail?.stopped || ''))
        if (!gotoTactical && dryCellKey && beforeGoto && state.pos && distTo(state.pos) >= distTo(beforeGoto) - 0.5) {
          const prev = dryFails.get(dryCellKey)
          const tries = (typeof prev === 'object' && prev ? prev.tries : 0) + (gotoExplicitFail ? 2 : 1)
          dryFails.set(dryCellKey, { t: nowMs, tries })
        }
      }
      // W65 (w63-l3-fullrun slot-1@108m & w64-l3-fullrun slot-1@29.1m): when TACTICAL aborts surface/goto underwater
      // (drowning / drowned mob), run TACTICAL-immune `unstuck` toward the dry ledge (or straight up) to physically
      // swim out / notch air instead of looping 0-ms TACTICAL aborts until drowning!
      if ((surfTactical || gotoTactical) && (sit.inWater || surfNoteStillWet) && !died) {
        log(`под землёй в воде: surface/goto прерваны TACTICAL — физический выход unstuck${dry && !dryAlreadyFailed ? ` к ${dry.x},${dry.y},${dry.z}` : ''}`)
        const u2 = await act('unstuck', dry && !dryAlreadyFailed ? { x: dry.x, y: dry.y, z: dry.z } : {})
        await sense()
        if (!sit.inWater) {
          if (sit.surface || y() >= 62) undergroundShoreFail = null
          dryFails.clear()
          return true
        }
        const u2Tac = u2?.status === 'interrupted' || u2?.code === 'TACTICAL'
        if (u2Tac && !shoreRes && !recentShoreFail && !died && !sit.inLava && sit.inWater && y() < 58 && process.env.ND_REFUGE_SHORE !== '0') {
          log(`под землёй в воде (y ${Math.round(y())}): surface и unstuck прерваны TACTICAL — воздушный карман через refuge(shore)`)
          shoreRes = await act('refuge', { shore: true, minHp: 16, maxSeconds: 8, why: 'под водой: TACTICAL на surface/unstuck — воздушный карман' })
          await sense()
          if (!sit.inWater) {
            if (sit.surface || y() >= 62) undergroundShoreFail = null
            dryFails.clear()
            return true
          }
        }
      }
      // W158 (w157-r1/s4 drowned at (9,47,-175) with 0 pickaxes: tunnel failed on cobblestone in a loop):
      // only run underwater stone tunnel dig when carrying a pickaxe; bare-handed underwater must use hand surface/pillar or unstuck.
      const hasPick = typeof have === 'function'
        ? have(/_pickaxe$/) > 0
        : (!state?.inventory || Object.entries(state.inventory).some(([k, v]) => /_pickaxe$/.test(k) && Number(v) > 0))
      if (sit.inWater && !died && hasPick) {
        const tUp = await act('tunnel', { direction: 'up', length: 3, timeoutSeconds: 20 })
        await sense()
        if (!sit.inWater) {
          if (sit.surface || y() >= 62) undergroundShoreFail = null
          dryFails.clear()
          return true
        }
        const upBlocked = !!(tUp?.detail?.stopped || tUp?.error || (tUp && tUp.status !== 'done'))
        if (sit.inWater && !died && upBlocked && state.pos) {
          const cardinals: Array<[string, number, number]> = [['east', 6, 0], ['south', 0, 6], ['west', -6, 0], ['north', 0, -6]]
          const startIdx = undergroundWaterLateralIdx++ % cardinals.length
          const [cardDir, dx, dz] = cardinals[startIdx]
          const stopWhy = String(tUp?.detail?.stopped || tUp?.error || 'вода сверху').slice(0, 60)
          log(`под землёй в воде: подъём вверх не прошёл (${stopWhy}) — смещаюсь вбок (${cardDir}) из-под воды`)
          const latG = await act('goto', { x: Math.round(state.pos.x + dx), y: Math.round(state.pos.y + 2), z: Math.round(state.pos.z + dz), range: 2, surface: false, timeoutSeconds: 15 })
          await sense()
          if (sit.inWater && !died && (latG?.status === 'interrupted' || latG?.code === 'TACTICAL')) {
            await act('unstuck', dry && !dryAlreadyFailed ? { x: dry.x, y: dry.y, z: dry.z } : {})
            await sense()
          }
          // W167 (w166 s4@68..69.2m): if the first cardinal tunnel hits "вода в 1 впереди", try remaining
          // cardinal walls instead of giving up and drowning on the spot!
          let latTunnelMoved = false
          for (let k = 0; k < cardinals.length && sit.inWater && !died; k++) {
            const tryDir = cardinals[(startIdx + k) % cardinals.length][0]
            const tBefore = state.pos ? { x: state.pos.x, y: state.pos.y, z: state.pos.z } : null
            const tr = await act('tunnel', { direction: tryDir, length: 4, torchEvery: 0, timeoutSeconds: 20 })
            await sense()
            if (!sit.inWater || died || tr?.status === 'interrupted' || tr?.code === 'TACTICAL') break
            const tMoved = tBefore && state.pos ? Math.hypot(state.pos.x - tBefore.x, state.pos.z - tBefore.z) : 0
            if (tMoved >= 1) { latTunnelMoved = true; break }
          }
          // W185 (w184-l3 s1@30..42m: 12 min trapped under riverbed at (46,59,34) where tunnel(up) hit
          // "water за потолком" and all 4 cardinal tunnels hit water with 0 movement, returning false without unstuck):
          // when overhead water AND all 4 lateral walls block tunneling, physically break out via unstuck on pass 1!
          if (sit.inWater && !died && !latTunnelMoved) {
            log(`под землёй в воде: вверх и все 4 стороны в воде — физический выход unstuck${dry && !dryAlreadyFailed ? ` к ${dry.x},${dry.y},${dry.z}` : ''}`)
            await act('unstuck', dry && !dryAlreadyFailed ? { x: dry.x, y: dry.y, z: dry.z } : {})
            await sense()
            if (!sit.inWater) {
              if (sit.surface || y() >= 62) undergroundShoreFail = null
              dryFails.clear()
              return true
            }
          }
        }
      } else if (sit.inWater && !died && !(surfTactical || gotoTactical)) {
        const hCell = state.pos ? `${Math.round(state.pos.x / 2)},${Math.round(state.pos.y / 2)},${Math.round(state.pos.z / 2)}` : ''
        const handSurfFresh = !hCell || !handSurfAt.has(hCell) || (nowMs - (handSurfAt.get(hCell) as number)) >= 30000
        // W167 (w166 s2@55..150m): when dry is null ("доступного берега не найдено") OR dryAlreadyFailed,
        // still invoke hand surface so wetLevel -> carveDryWaterStep can break 2 wall blocks and exit water!
        if ((!dry || dryAlreadyFailed) && handSurfFresh) {
          if (hCell) handSurfAt.set(hCell, nowMs)
          log('под землёй в воде без кирки: берега нет — пробую подъём/вырезку ступени рукой (hand:true, preferPillar:true)')
          await act('surface', { targetY: targetSurfY, timeoutSeconds: 30, hand: true, preferPillar: true })
          await sense()
          if (!sit.inWater) {
            if (sit.surface || y() >= 62) undergroundShoreFail = null
            dryFails.clear()
            return true
          }
        }
        await act('unstuck', dry && !dryAlreadyFailed ? { x: dry.x, y: dry.y, z: dry.z } : {})
        await sense()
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

// Навык отказал из-за моба рядом: штрек («дойдёт до меня»), литьё (CAST_UNSAFE), подъём («видит меня — спиной не полезу»),
// лесенка («бл. на моём уровне, видит меня» — W178 w177-l3 s2@44.5m creeper в 8.5 бл. на моём уровне, видит меня).
const MOB_BLOCKED = /дойдёт до меня|блоках (впереди|позади|снизу|сверху)|бл\. (снизу|сверху)|бл\. на моём уровне, (?:вплотную|видит меня)|CAST_UNSAFE|видит меня — спиной/
async function mobInTheWay (r) {
  const why = String((r && r.detail && r.detail.stopped) || '')
  if (died || !MOB_BLOCKED.test(why)) return false
  // Отказ штрека из закрытой клетки: эта стена ещё цела. tunnelAway проверит другой
  // выход, а реальный урон по-прежнему обработает act.
  if (r.detail?.threat?.rockBetween && r.detail.threat.inPath && tunnelingAway &&
      sit.work?.sealed && !r.detail.walked && !r.detail.dug) return false
  // W181 (w180-l3 s4@14.3m: tunnel(east) safely stopped before rock hiding a Skeleton at 3.5 bl.,
  // "порода между нами есть ... свободно: west, north, south", yet mobInTheWay dragged unshielded bot
  // into open fight(30) -> hp 18->7->0 DIED): keep rock wall closed vs unshielded ranged mob so caller rotates!
  const rockShields = !!(r.detail?.threat?.rockBetween) || /порода между нами есть/i.test(why)
  const shieldNow = typeof have === 'function' ? (have('shield') > 0 || /shield/.test(JSON.stringify(state.offHand || ''))) : false
  if (rockShields && !shieldNow && /skeleton|stray|bogged|pillager|witch/i.test(why)) {
    log(`стрелок за породой без щита (${why.slice(0, 70)}) — стену не вскрываю и в бой не лезу`)
    return false
  }
  if (r.mobAnswered) return true
  r.mobAnswered = true
  log(`моб мешает работе — отвечаю: ${why.slice(0, 80)}`)
  setFighting(true)
  try {
    await answerThreat()
    if (!died && typeof sense === 'function') await sense()
    // W180 (w179-l3 s3@18.6m) + W197 (w196-l25/s1@53.9m Hoglin 8 bl. outside shelter(enter) in Nether):
    // In Nether (or against hoglin/zoglin/piglin_brute/blaze/ghast/wither_skeleton), NEVER run open flee(15)
    // out of a shelter pocket into a Hoglin when foes===0 — re-seal with shelter(box) on the spot instead!
    const sealedNow = !!(sit.work && sit.work.sealed === true) || (typeof inSealedBurrow === 'function' && inSealedBurrow())
    const netherMobBlock = dim() === 'the_nether' || /hoglin|zoglin|piglin_brute|blaze|ghast|wither_skeleton/i.test(why)
    if (!died && !sit.surface && (sit.foes ?? 0) === 0 && !sit.inWater && netherMobBlock && !sealedNow) {
      log(`моб в Аду остановил копку (${why.slice(0, 60)}) — не выбегаю открытым flee наружу, закладываю проём (box)`)
      const bxMob = await act('shelter', { mode: 'box' })
      if (!died && (typeof closedShelter === 'function' ? closedShelter(bxMob) : !!(bxMob && bxMob.detail && bxMob.detail.sealed))) {
        markSealedBurrow()
      }
    } else if (!died && !sit.surface && (sit.foes ?? 0) === 0 && !sit.inWater && !netherMobBlock && (
      /creeper/i.test(why) ||
      (!sealedNow && ((state.health ?? 20) <= 12 || /закрыться не вышло/i.test(why)))
    )) {
      log(`${/creeper/i.test(why) ? 'крипер' : 'моб'} остановил копку под землёй (укрытие не закрыто) — не стою в wait(3), рву дистанцию (flee)`)
      await act('flee', { timeoutSeconds: 15 })
    } else if (process.env.ND_CROWD_REFUGE !== '0' && !died && !sit.foes && !sit.inWater && sealedNow) {
      await act('wait', { seconds: 3 })
    }
  } finally { setFighting(false) }
  return true
}

const CAVE_FOES = /^(zombie|husk|drowned|skeleton|stray|creeper|spider|cave_spider|enderman|witch|zombie_villager|slime|silverfish|bogged)$/
function cavesFoes (o) {
  const ents = (o && o.detail && Array.isArray(o.detail.entities)) ? o.detail.entities : []
  const f = ents.filter(e => CAVE_FOES.test(String(e.name || '').toLowerCase()) && (e.dist ?? 99) <= 24)
  return f.length ? f.map(e => e.name).slice(0, 4).join(', ') : ''
}

// W185 (w184-l3 s4@44.4m suffocated in a wall): remember falling gravel/sand ceiling columns so
// restEscapeClimb never follows up a gravel-stopped surface() with tunnel(up) in the same XZ column!
let fallingCeilingSpot = null
let lastDryEscapeFireAt = -Infinity
function markDryEscapeFire () {
  lastDryEscapeFireAt = typeof gameClock !== 'undefined' && gameClock && typeof gameClock.now === 'function' ? gameClock.now() : Date.now()
}
function recentDryEscapeFire (maxAgeMs = 12000) {
  if (!(lastDryEscapeFireAt > 0)) return false
  const now = typeof gameClock !== 'undefined' && gameClock && typeof gameClock.now === 'function' ? gameClock.now() : Date.now()
  return now >= lastDryEscapeFireAt && (now - lastDryEscapeFireAt) < maxAgeMs
}
function resetDryEscapeFire () { lastDryEscapeFireAt = -Infinity }
function markFallingCeiling (pos) {
  if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y) || !Number.isFinite(pos.z)) return
  const now = typeof gameClock !== 'undefined' && gameClock && typeof gameClock.now === 'function' ? gameClock.now() : Date.now()
  fallingCeilingSpot = { x: pos.x, y: pos.y, z: pos.z, at: now }
}
function nearFallingCeiling (pos = state && state.pos, radius = 2.6) {
  if (!fallingCeilingSpot || !pos) return false
  const now = typeof gameClock !== 'undefined' && gameClock && typeof gameClock.now === 'function' ? gameClock.now() : Date.now()
  if (now - fallingCeilingSpot.at > 120000) { fallingCeilingSpot = null; return false }
  return Math.hypot(pos.x - fallingCeilingSpot.x, pos.z - fallingCeilingSpot.z) <= radius &&
    Math.abs(pos.y - fallingCeilingSpot.y) <= 4
}
function resetFallingCeiling () { fallingCeilingSpot = null }

export { defenseOwnsBody, refugeRunning, awaitRefuge, afterRefuge, refugeRun, boxAndDown, markSealedBurrow, inSealedBurrow, resetSealedBurrow,
  markFallingCeiling, nearFallingCeiling, resetFallingCeiling, markDryEscapeFire, recentDryEscapeFire, resetDryEscapeFire,
  tunnelAway, hurtCause, hurtSource, awayFromWater, inlandWaterOrigin, waterNear,
  awayFromDanger, answerThreat, leaveWater, parseDryLedge, resetUndergroundWaterState, waitDugOut, MOB_BLOCKED, mobInTheWay, CAVE_FOES, cavesFoes }

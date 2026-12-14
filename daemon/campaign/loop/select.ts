'use strict'
// Выбор шага хода: нужные этапы, граф (intelligence.select), домой из Ада за недостающим, срочная еда, ожидание угрозы в Аду.
import { only, EYES_NEED, OW_DEEP } from '../flags'
import { state, sit, memorySnapshot, died, known, fightGearWanted, homeForGearState, blazeDugInAt, skyLavaSeen, bastionSearchRuns, bastionSearchSeconds, setBlazeDugInAt,
  setHomeForGearState, setStage } from '../state'
import { log } from '../log'
import { refresh, sense } from '../observe'
import { have, y, dim, pearlsNow, foodUnits, goldOn, lighter, FOOD, fireResNow, fireResReady } from '../queries'
import { STAGES, OTHER_WORLD, weakAndHungry, READY, netherLack, fightReady, fightLack, stageRun } from '../stages/table'
import { eyesWant, bastionPearlsPending, bastionSearchWanted, rodsWanted, netherRetryState } from '../nether-plan'
import { act } from '../act'
import { leaveWater, boxAndDown, markSealedBurrow, inSealedBurrow, markDryEscapeFire, recentDryEscapeFire } from '../danger'
import { returnFromNether, walkAway, carriedExitEyes, leaveBlazeFire } from '../travel'
import { ensurePick } from '../kit'
import { deepCast } from '../deep-cast'
import { continueFortressChoice, replenishNetherSupply, goldUp, ensureNearGoldBoots, shouldBurrowInNether, tryNetherPickRecovery } from '../nether-trip'
import { intelligence } from '../strategy-bridge'
import type { CampaignTurn, TurnFlow } from './turn'
import * as gameClock from '../../src/game-clock'

let homeWaits = 0
let goldUpAt = -Infinity
async function loopSelect (loop: CampaignTurn): Promise<TurnFlow | { need: any[], s: any }> {
  const { fails, failureKey, cooling } = loop
  const fireproof = state.fireResistance || state.tactics?.state?.fireResistance
  if ((sit.inLava || sit.onFire && !(dim() === 'the_nether' && fireproof)) && !died) {
    setStage('-')
    const nowMs = gameClock.now()
    const recentFireEsc = (loopSelect as any)._fireEscAt || 0
    // W61 (w60-l25-ne-run slot-3@32m: 8x escape_fire in open air on fortress bridge dropped y=83->71, hp20->0):
    // in Nether when NOT in lava (just burning from Blaze fireball), take cover in box/refuge whenever foes/threat
    // are present or escape_fire already ran within 12s; only run 1 quick escape_fire on calm fire-block burn (W55-1b).
    const netherBurnCover = dim() === 'the_nether' && !sit.inLava && sit.onFire &&
      ((sit.foes ?? 0) > 0 || (state.tactics?.threatLevel ?? 0) >= 1 || (nowMs - recentFireEsc < 12000))
    const fireBoxCor = (loopSelect as any)._fireBoxCor as { key: string; x?: number; y?: number; z?: number; at: number; count: number; unclosable?: boolean } | undefined
    const hereFireKey = state.pos ? `${Math.round(state.pos.x)},${Math.round(state.pos.y)},${Math.round(state.pos.z)}` : ''
    const sameUnclosableCliff = !!(fireBoxCor?.unclosable && state.pos &&
      typeof fireBoxCor.x === 'number' && typeof fireBoxCor.y === 'number' && typeof fireBoxCor.z === 'number' &&
      nowMs - fireBoxCor.at < 90000 &&
      Math.hypot(state.pos.x - fireBoxCor.x, state.pos.y - fireBoxCor.y, state.pos.z - fireBoxCor.z) <= 12)
    const recentBoxCornered = !!(fireBoxCor && fireBoxCor.count >= 1 && (
      (fireBoxCor.key === hereFireKey && nowMs - fireBoxCor.at < 15000) || sameUnclosableCliff
    ))
    const hasBoxBlocks = typeof have !== 'function' ||
      have(/^(netherrack|cobblestone|cobbled_deepslate|blackstone|dirt|coarse_dirt|basalt|polished_basalt|soul_sand|soul_soil|polished_blackstone_bricks|cracked_polished_blackstone_bricks|stone|deepslate|andesite|diorite|granite|tuff)$/) >= 4
    // W170 (w169-l3 s1@77.3м: hp=1 в огне без блоков крутил shelter(box) fail → refuge:NO_BLOCKS ×2 до смерти):
    // без >=4 строительных блоков не тратим ход на коробку, а при отказе shelter+refuge (CORNERED/NO_BLOCKS/NO_FOOD)
    // сразу помечаем клетку, чтобы следующий тик ушёл через escape_fire.
    if (netherBurnCover && !recentBoxCornered && (hasBoxBlocks || fireResNow() > 0)) {
      // W111 + W168 (w166-l25 s1@42м): горя под обстрелом с зельями FR — выпить FR; если зелье выпито,
      // не запускать следом 4× shelter(box)→refuge:CORNERED на той же незакрываемой клетке.
      if (fireResNow() > 0 && !state.tactics?.state?.contact && ((sit.foes ?? 0) > 0 || (state.health ?? 20) < 16)) {
        const frBefore = fireResNow()
        const db = await act('drink_buffs', { kinds: ['fire_resistance'] })
        await sense()
        const drankFr = !!(db?.detail?.drank || db?.detail?.active || fireResNow() < frBefore)
        if (died || state.fireResistance || state.tactics?.state?.fireResistance || !sit.onFire || drankFr) return 'continue'
      }
      if (!hasBoxBlocks) {
        log('в Аду в огне без строительных блоков — ухожу через escape_fire вместо пустой коробки')
        if (!sit.inLava && sit.onFire) (loopSelect as any)._fireEscAt = nowMs
        await act('escape_fire')
        return 'continue'
      }
      // W176 + W177 + W182 + W185 + W192 + W195 (w194-l25 s3@67.4m: hp=1, foes=0, threat=3, y=77 ran 3x escape_fire
      // in place on (71,77,63)!): require live foes>0 for heavyFireVolley, and NEVER repeat dry escape_fire within 12s
      // when carrying box blocks with foes===0 or on the exact same cell — fall through to fast shelter(box) instead!
      const dryEscRecent = !sit.inLava && (
        (nowMs - recentFireEsc < 12000) ||
        (typeof recentDryEscapeFire === 'function' && recentDryEscapeFire(12000))
      )
      const prevDryEscPos = (loopSelect as any)._fireEscPos
      const sameDryEscCell = !!(prevDryEscPos && state.pos &&
        Math.hypot(state.pos.x - prevDryEscPos.x, state.pos.y - prevDryEscPos.y, state.pos.z - prevDryEscPos.z) < 1.5)
      const skipRepeatDryEsc = dryEscRecent && hasBoxBlocks && ((sit.foes ?? 0) === 0 || sameDryEscCell)
      const highExposedBurn = (state.pos?.y ?? 64) >= 85 && (state.health ?? 20) <= 13
      const heavyFireVolley = (sit.foes ?? 0) > 0 && (
        ((state.tactics?.threatLevel ?? 0) >= 3 && ((sit.foes ?? 0) >= 2 || (state.health ?? 20) <= 16)) ||
        ((state.pos?.y ?? 64) >= 72 && (state.health ?? 20) <= 16 && (sit.foes ?? 0) >= 3 && (sit.surface === true || (state.tactics?.threatLevel ?? 0) >= 2))
      )
      if (!skipRepeatDryEsc && ((state.health ?? 20) <= 8 || highExposedBurn || heavyFireVolley)) {
        log(`в Аду в огне (${heavyFireVolley ? `плотный залп (threat=${state.tactics?.threatLevel ?? 0}, foes=${sit.foes ?? 0}, y=${Math.round(state.pos?.y ?? 0)}, хп ${Math.round(state.health ?? 0)})` : highExposedBurn ? `высокий уступ y=${Math.round(state.pos?.y ?? 0)}, хп ${Math.round(state.health ?? 0)}` : `критическое хп ${Math.round(state.health ?? 0)} <= 8`}) — сразу escape_fire вместо shelter(box)`)
        if (!sit.inLava && sit.onFire) {
          ;(loopSelect as any)._fireEscAt = nowMs
          ;(loopSelect as any)._fireEscPos = state.pos ? { x: state.pos.x, y: state.pos.y, z: state.pos.z } : null
          ;(state as any)._lastDryEscapeFireAt = nowMs
          if (typeof markDryEscapeFire === 'function') markDryEscapeFire()
        }
        await act('escape_fire')
        if (typeof sense === 'function') await sense()
        if (!died && dim() === 'the_nether' && !sit.inLava && (sit.foes ?? 0) > 0 && ((state.health ?? 20) <= 6 || heavyFireVolley)) {
          const zfVol = (loopSelect as any)._zeroFleePos
          const repeatZeroVol = !!(zfVol && state.pos && (nowMs - zfVol.at) < 15000 &&
            Math.hypot(state.pos.x - zfVol.x, state.pos.y - zfVol.y, state.pos.z - zfVol.z) < 1.5)
          const stepVolleyOff = async () => {
            if (!died && hasBoxBlocks && (state.health ?? 20) <= 6) {
              log(`в Аду в огне: flee не сдвинул при хп ${Math.round(state.health ?? 0)} — ставлю shelter(box)`)
              const bxV = await act('shelter', { mode: 'box' }).catch(() => null)
              const bxVStopped = String(bxV?.detail?.stopped || bxV?.detail?.why || '')
              if (!died && bxV && !/в клетке стоит|клетка не закрывается/.test(bxVStopped)) return
            }
            if (!died && state.pos) {
              const sRot = (((loopSelect as any)._fireStepRot || 0) + 1) % 4
              ;(loopSelect as any)._fireStepRot = sRot
              const sDirs = [[3, 0], [0, 3], [-3, 0], [0, -3]]
              const [sdx, sdz] = sDirs[sRot]
              log(`в Аду в огне: flee не сдвинул при хп ${Math.round(state.health ?? 0)} — шаг на 3 бл. (maxFallHp:0)`)
              await act('goto', { x: Math.round(state.pos.x + sdx), y: Math.round(state.pos.y), z: Math.round(state.pos.z + sdz), range: 1, descent: false, maxFallHp: 0, timeoutSeconds: 6 }).catch(() => null)
            }
          }
          if (repeatZeroVol && (state.health ?? 20) <= 6) {
            await stepVolleyOff()
          } else {
            const vfPos0 = state.pos ? { x: state.pos.x, y: state.pos.y, z: state.pos.z } : null
            await act('flee', { timeoutSeconds: 8, safeDist: 16, reason: 'выход из-под огненного залпа — разрыв дистанции' }).catch(() => null)
            const vfMoved = vfPos0 && state.pos ? Math.hypot(state.pos.x - vfPos0.x, state.pos.z - vfPos0.z) : 0
            if (!died && vfMoved < 1 && (state.health ?? 20) <= 6 && state.pos) {
              ;(loopSelect as any)._zeroFleePos = { x: state.pos.x, y: state.pos.y, z: state.pos.z, at: nowMs }
            }
          }
        }
        return 'continue'
      }
      if (process.env.ND_BLZ_RETRACE === '1' && await leaveBlazeFire()) return 'continue'
      log('в Аду в огне под огнём/повторно — закрываюсь коробкой и лечусь вместо бега escape_fire по обрыву')
      const hpBeforeFireBox = state.health ?? 20
      const sh = await act('shelter', { mode: 'box' })
      const boxUnclosed = /не удалось закрыться/.test(String(sh?.detail?.stopped || '')) || sh?.status === 'interrupted'
      if (!died && !boxUnclosed && sh?.detail?.sealed) {
        if (typeof markSealedBurrow === 'function') markSealedBurrow()
        const noFoodHere = (typeof have === 'function' && typeof FOOD !== 'undefined' && !have(FOOD)) && (state.food ?? 20) < 18
        if ((state.health ?? 20) <= 6 && noFoodHere && (sit.foes ?? 0) === 0) {
          await act('wait', { seconds: 3 })
          return 'continue'
        }
      }
      const blazeActive = (sit.fight?.order || []).some((e: any) => e?.name === 'blaze') ||
        (state.tactics?.state?.enemies || []).some((e: any) => e?.kind === 'blaze' && e.threatening)
      const spFirePt = (typeof memorySnapshot === 'object' && memorySnapshot?.places?.['спавнер блейзов']) ||
        (typeof known === 'object' && known?.fortress && typeof known.fortress === 'object' ? known.fortress : null)
      const nearFortressFire = !!(spFirePt && state.pos && Math.hypot((spFirePt.x ?? 0) - state.pos.x, (spFirePt.z ?? 0) - state.pos.z) <= 48)
      const unclosableBox = /клетка не закрывается|в клетке стоит/.test(String(sh?.detail?.stopped || ''))
      const unsealableUnderFire = unclosableBox && ((nearFortressFire && (sit.foes ?? 0) > 0) || (state.pos?.y ?? 64) >= 80)
      // W174 + W175 + W182 (w181-l25 s3@19..20м: клетка не закрывается целыми стенами на обрыве y=90→96):
      // при незакрываемой клетке сразу запоминаем сектор (12 бл. / 90 с) и уходим в escape_fire, не стоя в refuge!
      if (!died && boxUnclosed && sh?.status !== 'interrupted' && ((state.health ?? 20) < hpBeforeFireBox || blazeActive || unsealableUnderFire)) {
        ;(loopSelect as any)._fireBoxCor = {
          key: hereFireKey,
          x: state.pos?.x,
          y: state.pos?.y,
          z: state.pos?.z,
          at: gameClock.now(),
          count: (fireBoxCor && (fireBoxCor.key === hereFireKey || sameUnclosableCliff) && nowMs - fireBoxCor.at < 90000 ? fireBoxCor.count : 0) + 1,
          unclosable: unclosableBox || !!fireBoxCor?.unclosable
        }
        log('в Аду в огне: коробка на открытой клетке не закрылась под обстрелом — не стою в refuge, ухожу через escape_fire')
        if (!sit.inLava && sit.onFire) {
          ;(loopSelect as any)._fireEscAt = nowMs
          ;(state as any)._lastDryEscapeFireAt = nowMs
          if (typeof markDryEscapeFire === 'function') markDryEscapeFire()
        }
        await act('escape_fire')
        return 'continue'
      }
      // W206: if shelter(box) returned unclosable at critical hp<=6 in Nether fire, NEVER fall into refuge on the unclosable cell —
      // step 3 bl. (maxFallHp:0) off it immediately!
      if (!died && unclosableBox && (state.health ?? 20) <= 6 && state.pos) {
        const sRot = (((loopSelect as any)._fireStepRot || 0) + 1) % 4
        ;(loopSelect as any)._fireStepRot = sRot
        const sDirs = [[3, 0], [0, 3], [-3, 0], [0, -3]]
        const [sdx, sdz] = sDirs[sRot]
        log(`в Аду в огне: коробка не закрывается при хп ${Math.round(state.health ?? 0)} — шаг на 3 бл. (maxFallHp:0) вместо refuge`)
        await act('goto', { x: Math.round(state.pos.x + sdx), y: Math.round(state.pos.y), z: Math.round(state.pos.z + sdz), range: 1, descent: false, maxFallHp: 0, timeoutSeconds: 6 }).catch(() => null)
        return 'continue'
      }
      // W183 (w182-l3 s1@94м: shelter(box) прерван тактикой/огнём на y=49 при hp<=13): не идём в refuge, сразу escape_fire!
      if (!died && sh?.status === 'interrupted' && (state.health ?? 20) <= 13 && sit.onFire) {
        log('в Аду в огне: shelter(box) прерван при малом хп — сразу ухожу через escape_fire')
        if (!sit.inLava && sit.onFire) {
          ;(loopSelect as any)._fireEscAt = nowMs
          ;(state as any)._lastDryEscapeFireAt = nowMs
          if (typeof markDryEscapeFire === 'function') markDryEscapeFire()
        }
        await act('escape_fire')
        return 'continue'
      }
      const rf = !died ? await act('refuge', { minHp: 16, maxSeconds: 30, stayIn: true, why: 'в Аду в огне — коробка и отхил' }) : null
      const rfHardFail = !!(rf && (rf.code === 'CORNERED' || rf.code === 'NO_BLOCKS' || rf.code === 'NO_FOOD' ||
        /CORNERED|NO_BLOCKS|NO_FOOD/.test(String(rf.detail?.stopped || ''))))
      // W173 (w172-l3 s1@72м): серия мгновенных TACTICAL-обрывов refuge(0.3с) без отхила (hp 9→3) при горении —
      // тоже помечаем клетку, чтобы уйти через escape_fire вместо 12× спина на месте.
      const rfTacNoHeal = !!(rf && (rf.status === 'interrupted' || rf.code === 'TACTICAL') && (state.health ?? 20) <= hpBeforeFireBox)
      if ((rfHardFail && boxUnclosed) || rfTacNoHeal || unclosableBox) {
        ;(loopSelect as any)._fireBoxCor = {
          key: hereFireKey,
          x: state.pos?.x,
          y: state.pos?.y,
          z: state.pos?.z,
          at: gameClock.now(),
          count: (fireBoxCor && fireBoxCor.key === hereFireKey && nowMs - fireBoxCor.at < 15000 ? fireBoxCor.count : 0) + 1,
          unclosable: unclosableBox || !!fireBoxCor?.unclosable
        }
      }
      return 'continue'
    }
    const escPos0 = state.pos ? { x: state.pos.x, y: state.pos.y, z: state.pos.z } : null
    if (!sit.inLava && sit.onFire) {
      ;(loopSelect as any)._fireEscAt = nowMs
      ;(loopSelect as any)._fireEscPos = escPos0
      ;(state as any)._lastDryEscapeFireAt = nowMs
      if (typeof markDryEscapeFire === 'function') markDryEscapeFire()
    }
    log(`${sit.inLava ? 'в лаве' : 'в огне'} — уступаю выходу из огня/тактике, не запускаю pack/goto/ne_burrow`)
    const escRes = await act('escape_fire')
    // W199 + W200 (w198-l25/s2 Ghast wait:DAMAGE loop; w199-l25/s1 goto(6) stepped into fire block):
    // if dry Nether escape_fire failed ("некуда") or didn't move off an unclosable cell after wait:DAMAGE,
    // use a short 3-block cautious step (maxFallHp:0) ONLY after fire fails/clears, or flee if foes>0!
    const escMoved = escPos0 && state.pos ? Math.hypot(state.pos.x - escPos0.x, state.pos.z - escPos0.z) : 1
    const escFailed = !!(escRes && (escRes.code === 'FAILED' || escRes.status === 'failed'))
    const recentWaitDmg = (nowMs - ((loopSelect as any)._fireWaitDmgAt || 0)) < 15000
    if (!died && dim() === 'the_nether' && !sit.inLava && (escFailed || recentWaitDmg || (recentBoxCornered && escMoved < 1)) && state.pos) {
      const zfSel = (loopSelect as any)._zeroFleePos
      const repeatZeroFlee = !!(zfSel && (nowMs - zfSel.at) < 15000 &&
        Math.hypot(state.pos.x - zfSel.x, state.pos.y - zfSel.y, state.pos.z - zfSel.z) < 1.5)
      const fireBlocksSel = typeof have === 'function'
        ? have(/^(cobblestone|cobbled_deepslate|netherrack|blackstone|dirt|stone|basalt|polished_basalt|nether_bricks|polished_blackstone_bricks|cracked_polished_blackstone_bricks)$|_planks$/)
        : 0
      const stepFireOff = async (whyLabel: string) => {
        if (!died && fireBlocksSel >= 6 && (state.health ?? 20) <= 6) {
          log(`в Аду в огне (${whyLabel}, хп ${Math.round(state.health ?? 0)}) — ставлю shelter(box) вместо повторного flee`)
          const bxF = await act('shelter', { mode: 'box' }).catch(() => null)
          const bxFStopped = String(bxF?.detail?.stopped || bxF?.detail?.why || '')
          if (!died && bxF && !/в клетке стоит|клетка не закрывается/.test(bxFStopped)) return
        }
        if (!died && state.pos) {
          const sRot = (((loopSelect as any)._fireStepRot || 0) + 1) % 4
          ;(loopSelect as any)._fireStepRot = sRot
          const sDirs = [[3, 0], [0, 3], [-3, 0], [0, -3]]
          const [sdx, sdz] = sDirs[sRot]
          log(`в Аду в огне: ${whyLabel} — короткий шаг на 3 бл. (maxFallHp:0)`)
          await act('goto', { x: Math.round(state.pos.x + sdx), y: Math.round(state.pos.y), z: Math.round(state.pos.z + sdz), range: 1, descent: false, maxFallHp: 0, timeoutSeconds: 8 }).catch(() => null)
        }
      }
      if ((sit.foes ?? 0) > 0 && !(repeatZeroFlee && (state.health ?? 20) <= 6)) {
        const fPos0 = { x: state.pos.x, y: state.pos.y, z: state.pos.z }
        log('в Аду в огне: после урона/незакрываемой клетки не стою в wait(1) — отхожу (flee)')
        await act('flee', { timeoutSeconds: 8, safeDist: 16, reason: 'выход с горящей незакрываемой клетки' }).catch(() => null)
        const fMoved = state.pos ? Math.hypot(state.pos.x - fPos0.x, state.pos.z - fPos0.z) : 0
        if (!died && fMoved < 1 && (state.health ?? 20) <= 6 && state.pos) {
          ;(loopSelect as any)._zeroFleePos = { x: state.pos.x, y: state.pos.y, z: state.pos.z, at: nowMs }
        }
      } else {
        await stepFireOff(repeatZeroFlee ? 'повторный flee запрещён' : (escFailed ? 'escape_fire некуда' : 'после урона/незакрываемой клетки'))
      }
      return 'continue'
    }
    if (!died && !sit.inWater) {
      const wr = await act('wait', { seconds: 1 })
      if (wr && (wr.code === 'DAMAGE' || wr.status === 'interrupted' || (wr.by && wr.by.type === 'damage'))) {
        ;(loopSelect as any)._fireWaitDmgAt = gameClock.now()
      }
    }
    return 'continue'
  }
  if (only && dim() !== 'overworld' && !have(/_pickaxe$/)) { setStage('-'); await ensurePick() }
  // Золотая броня в Аду до выхода к пиглинам: >= 4 слитков (или 36 самородков) — сразу скрафтить/надеть;
  // >= 18 самородков без брони (wave8-ab слот 4: 35/36 самородков и поход к бастиону без брони → смерть от пиглинов) — короткий добор 1–2 руд.
  if (dim() === 'the_nether' && !goldOn() && !died && !sit.inLava && !sit.onFire && (state.tactics?.threatLevel ?? 0) < 2 && sit.foes === 0) {
    const goldNuggetsTotal = have('gold_nugget') + 9 * have('gold_ingot') + 81 * have('gold_block')
    if (have(/^golden_(helmet|chestplate|leggings|boots)$/)) {
      setStage('-'); await act('armor')
    } else if (process.env.ND_BAST_GOLD_ON !== '0' && goldNuggetsTotal >= 36 && gameClock.now() - goldUpAt > 60000) {
      goldUpAt = gameClock.now(); setStage('-'); await goldUp()
    } else if (!only && goldNuggetsTotal >= 14 && have(/^(stone|iron|diamond|netherite)_pickaxe$/) > 0 && (state.health ?? 20) >= 12 &&
        (state.tactics?.threatLevel ?? 0) < 1 && (state.pos?.y ?? 64) > 40) {
      setStage('-'); await ensureNearGoldBoots()
    }
  }
  const need = STAGES.filter(s => !(only && !only.includes(s.name)) && s.needed() && (dim() === 'overworld' || OTHER_WORLD.has(s.name)))
  const selection = only ? null : await intelligence.select(need, cooling, name => cooling({ name }))
  if (selection) homeWaits = 0
  if (await continueFortressChoice(selection, fails.get(failureKey('nether')))) return 'continue'
  if (!selection && dim() === 'the_nether' && !bastionPearlsPending() && need.some(s => s.name === 'nether') && (!READY.nether() || (fightGearWanted && !fightReady())) &&
      homeForGearState?.observed !== netherRetryState(homeForGearState?.origin)) {
    setStage('-')
    // ND_NE_HOME_PRICE=1 (поток ne 21.10, выкл.): «домой за недостающим» — ход по цене, а не ворота (правило гибкости). 0 кирок — сперва
    // кирка в Аду (стебли → доски → палки, блэкстоун/булыжник: nether-supply); не хватает только еды «на ифритов» (порог 6 ед., не
    // физика), а жемчуг ещё нужен — дело в Аду по графу, наверх не идти (17 прогонов b86/c92/c94/d94 уходили наверх на 3–13-й мин,
    // наверху — смерть на этапе wood).
    if (process.env.ND_NE_HOME_PRICE === '1') {
      const PICK = /^(stone|iron|diamond|netherite)_pickaxe$/
      if (!have(PICK) && (state.health ?? 20) >= 12) {
        const quick = await tryNetherPickRecovery()
        if (died || dim() !== 'the_nether') return 'continue'
        if (quick.recovered || have(PICK)) { log(`кирка в Аду восстановлена (${quick.crafted || 'pickaxe'}) — домой не иду`); return 'continue' }
        log('кирок нет — сперва кирка из того, что есть в Аду (стебли, блэкстоун), домой — только если не выйдет')
        const supply = await replenishNetherSupply()
        await refresh()
        if (died || dim() !== 'the_nether') return 'continue'
        if (have(PICK)) { log(`кирка в Аду: ${supply.ready ? 'запас пополнен' : supply.reason || 'есть'} — домой не иду`); return 'continue' }
      }
      // Не вечно: 6 ожиданий подряд без выбора графа (≈ 30 с и больше) — прежний ход домой.
      if (have(PICK) && pearlsNow() < eyesWant() && (state.health ?? 20) >= 10 && foodUnits() >= 1 && homeWaits++ < 6) {
        log(`на ифритов не хватает ${netherLack()}, но жемчуг нужен (${pearlsNow()}/${eyesWant()}) и хп ${Math.round(state.health ?? 0)} — домой не иду, дело в Аду`)
        const burrow = shouldBurrowInNether({ why: 'граф молчит — жду смены причины в толще', requireThreat: true })
        if (burrow.allow) await act('ne_burrow', { why: 'граф молчит — жду смены причины в толще', ...(burrow.sealBlock ? { item: burrow.sealBlock, preferSoft: true } : {}) })
        await act('wait', { seconds: 5 })
        return 'continue'
      }
    }
    if ((state.health ?? 20) <= 6 && ((sit.foes ?? 0) > 0 || (state.tactics?.threatLevel ?? 0) >= 1)) {
      const hasCoverBlocks = typeof have !== 'function' ||
        have(/^(netherrack|cobblestone|cobbled_deepslate|blackstone|dirt|coarse_dirt|basalt|polished_basalt|soul_sand|soul_soil|polished_blackstone_bricks|cracked_polished_blackstone_bricks|stone|deepslate|andesite|diorite|granite|tuff)$/) >= 4
      const selOrder = (sit.fight && Array.isArray(sit.fight.order)) ? sit.fight.order : []
      const selFirst = (sit.fight && sit.fight.first) || sit.first || {}
      // W196 (w195-l25/s1@60.2m: Zombified Piglin inside hitbox broke shelter(box) "в клетке стоит ..."):
      // when a melee mob is already inside our cell (dist<=1.9), shelter(box) cannot place blocks — flee immediately!
      const mobInCellSel = (!selFirst.ranged && Number.isFinite(selFirst.dist) && selFirst.dist <= 1.9) ||
        selOrder.some(o => o && !o.ranged && Number.isFinite(o.dist) && o.dist <= 1.9)
      if (!hasCoverBlocks || mobInCellSel) {
        log(`критически мало хп (${Math.round(state.health ?? 0)}) под угрозой (${mobInCellSel ? 'моб в клетке' : 'нет строительных блоков'}) — сразу отхожу (flee), не стою в shelter/refuge`)
        await act('flee', { timeoutSeconds: 10, safeDist: 20, reason: mobInCellSel ? 'моб в клетке — отрыв до укрытия' : 'критическое хп без блоков — отрыв' }).catch(() => null)
        return 'continue'
      }
      log(`критически мало хп (${Math.round(state.health ?? 0)}) под угрозой — закрываюсь в укрытии вместо выхода домой`)
      const bxSel = await act('shelter', { mode: 'box' })
      if (died) return 'continue'
      const bxSelStopped = String(bxSel?.detail?.stopped || bxSel?.detail?.why || '')
      if (/в клетке стоит|клетка не закрывается/.test(bxSelStopped)) {
        if (/клетка не закрывается/.test(bxSelStopped) && !/в клетке стоит/.test(bxSelStopped) && state.pos && (sit.foes ?? 0) === 0) {
          const stepDirs: Array<[number, number]> = [[3, 0], [0, 3], [-3, 0], [0, -3]]
          const idx = ((loopSelect as any)._unclosableRot = (((loopSelect as any)._unclosableRot || 0) + 1) % 4)
          const [dx, dz] = stepDirs[idx]
          log(`коробка не закрывается (${bxSelStopped}) при хп ${Math.round(state.health ?? 0)} — сдвигаюсь на 3 бл. и повторяю shelter(box)`)
          await act('goto', { x: Math.round(state.pos.x + dx), z: Math.round(state.pos.z + dz), range: 1, descent: false, maxFallHp: 0, timeoutSeconds: 6 }).catch(() => null)
          if (!died) await act('shelter', { mode: 'box' }).catch(() => null)
          return 'continue'
        }
        log(`коробка не встала (${bxSelStopped}) — сразу рву дистанцию (flee), не повторяю укрытие на занятой клетке`)
        await act('flee', { timeoutSeconds: 10, safeDist: 20, reason: 'клетка занята/не закрывается — отрыв' }).catch(() => null)
        return 'continue'
      }
      if (!died) await act('refuge', { minHp: 16, maxSeconds: 30, stayIn: true, why: 'критическое хп под огнём — укрытие перед возвратом' })
      return 'continue'
    }
    log(`для ифритов не хватает ${fightGearWanted ? fightLack() : netherLack()} — домой за недостающим`)
    await returnFromNether()
    if (dim() === 'the_nether') {
      const burrow = shouldBurrowInNether({ why: 'домой не вышло', requireThreat: true })
      if (burrow.allow) await act('ne_burrow', { why: 'домой не вышло', ...(burrow.sealBlock ? { item: burrow.sealBlock, preferSoft: true } : {}) })
      else log(`домой не вышло — в коробку не закрываюсь (${burrow.reason === 'no-threat' ? 'угрозы нет' : 'нет мягкого блока/кирки для выхода'})`)
      setHomeForGearState({ observed: netherRetryState(), origin: state.pos && { ...state.pos } })
    }
    return 'continue'
  }
  if (!selection && !need.length && dim() === 'the_nether') {
    setStage('-')
    log('в Аду делать нечего (кирки нет или стержни есть) — домой через портал')
    await returnFromNether()
    return 'continue'
  }
  if (!selection && !need.length) {
    setStage('-')
    if (known.dragonWon) { log('все этапы готовы'); return 'break' }
    if (only) { log(`нужных этапов нет среди ${only.join(',')} — запуск окончен (дракон жив: жемчуга ${pearlsNow()} из ${EYES_NEED}, очей ${have('ender_eye')})`); return 'break' }
    log(`нужных этапов нет, а дракон жив (жемчуга ${pearlsNow()} из ${EYES_NEED}, очей ${have('ender_eye')}) — жду перемены, остановит сторож`)
    if (dim() === 'overworld') await leaveWater()
    await act('wait', { seconds: 60 })
    return 'continue'
  }
  const foodFail = fails.get('food')
  const urgentOk = x => !cooling(x) || ((process.env.ND_OW_PAUSE_CAUSE !== '1' || dim() !== 'overworld') &&
    (!foodFail || gameClock.now() - (foodFail.at || 0) > 90000))
  const urgent = weakAndHungry() ? need.find(x => x.name === 'food' && urgentOk(x) && x.ready() && !x.defer()) : null
  const legacy = only && (urgent || need.find(x => !cooling(x) && x.ready() && !x.defer()))
  let s = legacy ? (only ? legacy : intelligence.wrap(legacy)) : selection?.stage
  if (!s && dim() === 'the_nether' && (state.tactics?.threatLevel ?? 0) >= 2 && loop.netherThreatWaits < 20 && !died) {
    await loopNetherThreat(loop)
    return 'continue'
  }
  if (s || (state.tactics?.threatLevel ?? 0) < 2) loop.netherThreatWaits = 0
  // W21 (w20-l2-ow slot-3): под землёй (y<40) с водой и огнивом при OW_DEEP никогда не лезть наверх в ScoutLava — сразу deepCast к -54!
  // W24 (w23-l3-fullrun slot-3, WATCHDOG:food 45м / 1737× цикл): никогда не редиректить в deepCast без кирки и дерева на кирку,
  // и не повторять редирект с той же клетки после пустого захода без прогресса (<4 бл.).
  const chosenId = s?.pauseKey || selection?.strategy?.id || ''
  const hasPickOrWood = have(/_pickaxe$/) > 0 ||
    ((have('crafting_table') > 0 || have(/_planks$/) + 4 * have(/_(log|stem)$/) >= 4) &&
      (have('stick') >= 2 || have(/_planks$/) >= 2 || have(/_(log|stem)$/) >= 1))
  const deepStall = (loop as any).deepRedirectStall as { x: number; y: number; z: number } | null | undefined
  const deepStalledHere = !!(deepStall && state.pos &&
    Math.hypot(state.pos.x - deepStall.x, state.pos.y - deepStall.y, state.pos.z - deepStall.z) < 4)
  if (known.portal) (loop as any).deepRedirectCount = 0
  const deepRedirectExhausted = !sit.night && (((loop as any).deepRedirectCount || 0) >= 1)
  if (s && !only && dim() === 'overworld' && !died && !sit.surface && (state.pos?.y ?? 64) < 40 &&
      have('water_bucket') > 0 && lighter() && (OW_DEEP || process.env.ND_OW_DEEP_LAVA === '1') &&
      !(skyLavaSeen && !skyLavaSeen.hint) && chosenId === 'ScoutLava') {
    const woodStage = need.find(x => x.name === 'wood')
    if (!hasPickOrWood && woodStage) {
      if (!cooling(woodStage)) {
        log(`под землёй без кирки и дерева (y ${Math.round(state.pos?.y ?? 0)}) — вместо deepCast иду в wood наверх`)
        s = woodStage
      }
    } else if (!deepStalledHere && !deepRedirectExhausted) {
      const beforeDeep = state.pos ? { x: state.pos.x, y: state.pos.y, z: state.pos.z } : null
      log(`под землёй с водой и огнивом (y ${Math.round(state.pos?.y ?? 0)}) — вместо подъёма в ScoutLava сразу иду в deepCast к -54`)
      fails.delete(failureKey('DeepLavaPortal'))
      setStage('cast')
      try {
        await deepCast()
      } catch (e: any) {
        if (e && e.stopCampaign) throw e
        log(`глубокое литьё из loopSelect прервалось (${String((e && e.message) || e).slice(0, 120)}) — продолжаю цикл`)
      }
      const afterDeep = state.pos
      const movedDeep = beforeDeep && afterDeep
        ? Math.hypot(afterDeep.x - beforeDeep.x, afterDeep.y - beforeDeep.y, afterDeep.z - beforeDeep.z) : 0
      if (!known.portal) (loop as any).deepRedirectCount = ((loop as any).deepRedirectCount || 0) + 1
      if (!known.portal && movedDeep < 4 && afterDeep) (loop as any).deepRedirectStall = { x: afterDeep.x, y: afterDeep.y, z: afterDeep.z }
      else if (movedDeep >= 4 || known.portal) (loop as any).deepRedirectStall = null
      return 'continue'
    }
  }
  // W21 (w20-l2-ow slot-4): не спускаться в DeepLavaPortal с пустым ведром — сначала набрать воду (GetWater)!
  if (s && !only && dim() === 'overworld' && !died && !have('water_bucket') && have(/^bucket$/) > 0 &&
      chosenId === 'DeepLavaPortal') {
    const waterStage = need.find(x => x.name === 'water')
    if (waterStage && !cooling(waterStage) && !cooling({ name: 'GetWater' })) {
      log('пустое ведро — сначала за водой (GetWater), не копаю DeepLavaPortal всухую')
      s = waterStage
    }
  }
  // W63 (w62-l3-fullrun s3@39m, s4@7..19m): on daytime surface with water_bucket+lighter and no known lava,
  // try 1 quick surface lava scan (90s) BEFORE diving 118 blocks down in DeepLavaPortal (which burned 50-80 min!).
  // W74 (w73-l3-fullrun slot-2@22.3m CRASH exit=1): skip when weakAndHungry/hp<=8, setStage('-'), and wrap in
  // try/catch so act() abort ("хп 7 и еды нет — бросаю ...") never escapes loopSelect uncaught!
  if (s && !only && dim() === 'overworld' && !died && !OW_DEEP && sit.surface && !sit.night && !sit.dusk &&
      (state.health ?? 20) > 8 && !(typeof weakAndHungry === 'function' && weakAndHungry()) &&
      have('water_bucket') > 0 && lighter() && !known.portal && !known.lava &&
      chosenId === 'DeepLavaPortal' && !(loop as any)._surfLavaScouted) {
    ;(loop as any)._surfLavaScouted = true
    setStage('-')
    log('днём поверху с готовым набором — сначала 1 быстрая наземная разведка лавы (90 с) перед спуском DeepLavaPortal')
    try {
      await act('observe', { radius: 64 })
      if (!died && !known.lava) {
        await act('explore', { block: 'lava', lavaSource: true, radius: 48, stepDistance: 80, surface: true, timeoutSeconds: 90 })
      }
    } catch (e: any) {
      if (e && e.stopCampaign) throw e
      log(`наземная разведка лавы перед DeepLavaPortal прервана (${String((e && e.message) || e).slice(0, 100)}) — продолжаю цикл`)
      return 'continue'
    }
    if (!died && known.lava) {
      log(`наземная разведка нашла лаву ${known.lava.x},${known.lava.y},${known.lava.z} — отменяю спуск DeepLavaPortal, лью поверху`)
      return 'continue'
    }
  }
  // W37-2 (w36-l3-fullrun slot-3@80..86m) + W203 (w202-l3/s1@29m: marched 190->250 bl. away from portal right into
  // nightfall -> 40-min delay cast 22m -> Nether 62m!): only walk 64 bl. to reopen FindFood when ACTUALLY near the
  // portal (<=48 bl.), before late afternoon (tod<11000), and at most 2 walks per portal before letting EnterNether run!
  if (typeof foodUnits === 'function' && foodUnits() > 0) (loopSelect as any)._portalFoodWalks = 0
  const pDistSel = state.pos && known.portal && Number.isFinite(known.portal.x) && Number.isFinite(known.portal.z)
    ? Math.hypot(state.pos.x - known.portal.x, state.pos.z - known.portal.z) : 0
  const todSel = Number.isFinite(sit.tod) ? sit.tod : null
  if (s && !only && dim() === 'overworld' && !died && known.portal &&
      (s.name === 'nether' || chosenId === 'EnterNether') &&
      (cooling({ name: 'FindFood' }) || cooling({ name: 'food' })) &&
      sit.surface && !sit.night && !sit.dusk && !sit.foes &&
      pDistSel <= 48 && (todSel === null || todSel < 11000) &&
      (((loopSelect as any)._portalFoodWalks || 0) < 2) &&
      typeof foodUnits === 'function' && foodUnits() === 0 &&
      ((state.health ?? 20) <= 15 || (state.food ?? 20) <= 14) &&
      typeof walkAway === 'function') {
    const nowMs = gameClock.now()
    const lastWalk = (loopSelect as any)._portalFoodWalkAt || 0
    if (nowMs - lastWalk >= 60000) {
      ;(loopSelect as any)._portalFoodWalkAt = nowMs
      ;(loopSelect as any)._portalFoodWalks = ((loopSelect as any)._portalFoodWalks || 0) + 1
      const angle = (loopSelect as any)._portalFoodAngle || 0
      ;(loopSelect as any)._portalFoodAngle = angle + Math.PI / 2
      log(`у портала еды 0 (хп ${Math.round(state.health ?? 0)}, сытость ${Math.round(state.food ?? 0)}) и FindFood на паузе — ухожу на 64 бл. к новому сектору для охоты вместо пинг-понга портала`)
      await walkAway(64, angle)
      fails.delete(failureKey('FindFood'))
      fails.delete(failureKey('food'))
      return 'continue'
    }
  }
  // W61 (w60-l25-ne-run slot-4@38.9m: exited blaze at hp=3, 0 food after 7 kills -> immediately launched
  // ReturnHomeForSupply -> nether_tunnel into Blaze fireballs -> DIED):
  // at critical HP <= 6 in Nether under active foes/threat, seal in cover/refuge first before ReturnHomeForSupply!
  // W75 (w74-l3-fullrun slot-2@56m): when leaving Blazes with 0 food and no FR (hp<=12 or food<18) while exposed to
  // visible foes, seal in ne_burrow/box once before ReturnHomeForSupply starts tunneling.
  const hasFrSel = typeof fireResReady === 'function' && fireResReady()
  const hasFoodSel = typeof FOOD !== 'undefined' ? have(FOOD) > 0 : (typeof foodUnits === 'function' && foodUnits() > 0)
  const noFoodNoFrSel = !hasFrSel && !hasFoodSel && ((state.health ?? 20) <= 12 || (state.food ?? 20) < 18)
  const nowCoverMs = gameClock.now()
  const needNoFoodCover = noFoodNoFrSel && (state.health ?? 20) > 6 && !inSealedBurrow() && (sit.foes ?? 0) > 0 &&
    (nowCoverMs - ((loopSelect as any)._noFoodRetreatCoverAt || 0) >= 30000)
  if (s && dim() === 'the_nether' && !died &&
      (((state.health ?? 20) <= 6 && ((sit.foes ?? 0) > 0 || (state.tactics?.threatLevel ?? 0) >= 1)) || needNoFoodCover) &&
      (s.name === 'ReturnHomeForSupply' || chosenId === 'ReturnHomeForSupply')) {
    setStage('-')
    if (needNoFoodCover) {
      ;(loopSelect as any)._noFoodRetreatCoverAt = nowCoverMs
      log(`еды 0 и без огнестойкости (хп ${Math.round(state.health ?? 0)}, сытость ${Math.round(state.food ?? 0)}) под врагами — закрываюсь в укрытии перед ReturnHomeForSupply`)
      const burrow = shouldBurrowInNether({ why: 'нет еды без FR перед ReturnHomeForSupply', requireThreat: false })
      if (burrow.allow) {
        const br = await act('ne_burrow', { why: 'нет еды без FR перед ReturnHomeForSupply', ...(burrow.sealBlock ? { item: burrow.sealBlock, preferSoft: true } : {}) })
        if (br?.detail?.ok === true && br?.detail?.sealed !== false) markSealedBurrow()
      } else if (burrow.reason === 'no-soft-seal-block') {
        // W183 (w182-l3 s4@76..150м): при 0 кирок и отсутствии мягких блоков НИКОГДА не замуровываемся через shelter(box)
        // в твёрдый blackstone/cobble — вместо этого рвём дистанцию flee!
        log('нет кирки и мягких блоков — не замуровываюсь в камень через shelter(box), отхожу (flee)')
        await act('flee', { timeoutSeconds: 8, safeDist: 16, reason: 'нет кирки для укрытия — отход перед ReturnHomeForSupply' }).catch(() => null)
      } else {
        const bxNoFood = await act('shelter', { mode: 'box' })
        const bxNoFoodStopped = String(bxNoFood?.detail?.stopped || bxNoFood?.detail?.why || '')
        if (!died && /в клетке стоит|клетка не закрывается/.test(bxNoFoodStopped)) {
          if (/клетка не закрывается/.test(bxNoFoodStopped) && !/в клетке стоит/.test(bxNoFoodStopped) && state.pos) {
            const stepDirs: Array<[number, number]> = [[3, 0], [0, 3], [-3, 0], [0, -3]]
            const idx = ((loopSelect as any)._unclosableRot = (((loopSelect as any)._unclosableRot || 0) + 1) % 4)
            const [dx, dz] = stepDirs[idx]
            log(`коробка не закрывается без еды (${bxNoFoodStopped}) — шаг на 3 бл. и повтор shelter(box)`)
            await act('goto', { x: Math.round(state.pos.x + dx), z: Math.round(state.pos.z + dz), range: 1, descent: false, maxFallHp: 0, timeoutSeconds: 6 }).catch(() => null)
            if (!died) {
              const bxRetry = await act('shelter', { mode: 'box' })
              const bxRetryStopped = String(bxRetry?.detail?.stopped || bxRetry?.detail?.why || '')
              if (!/в клетке стоит|клетка не закрывается/.test(bxRetryStopped)) return 'continue'
            }
          }
          if (!died) {
            log(`коробка не встала (${bxNoFoodStopped}) — отхожу (flee)`)
            await act('flee', { timeoutSeconds: 8, safeDist: 16, reason: 'клетка не закрывается без еды — отход' }).catch(() => null)
          }
        }
      }
      return 'continue'
    }
    log(`критически мало хп (${Math.round(state.health ?? 0)}) под угрозой в Аду — закрываюсь в укрытии вместо ReturnHomeForSupply`)
    const burrow = shouldBurrowInNether({ why: 'критическое хп перед ReturnHomeForSupply', requireThreat: false })
    if (burrow.allow) {
      await act('ne_burrow', { why: 'критическое хп перед ReturnHomeForSupply', ...(burrow.sealBlock ? { item: burrow.sealBlock, preferSoft: true } : {}) })
    } else if (burrow.reason === 'no-soft-seal-block') {
      log('критическое хп без кирки и мягких блоков — не замуровываюсь в камень, отхожу (flee)')
      await act('flee', { timeoutSeconds: 8, safeDist: 16, reason: 'критическое хп без кирки — отход' }).catch(() => null)
    } else {
      // W205 (w204-l25/s1@68.2m hp=3): if shelter(box) fails "клетка не закрывается", step 3 bl. (maxFallHp:0) + retry box or flee
      // instead of standing on the unclosable cell and calling NO_FOOD refuge!
      const bx2 = await act('shelter', { mode: 'box' })
      const bx2Stopped = String(bx2?.detail?.stopped || bx2?.detail?.why || '')
      if (!died && /в клетке стоит|клетка не закрывается/.test(bx2Stopped)) {
        if (/клетка не закрывается/.test(bx2Stopped) && !/в клетке стоит/.test(bx2Stopped) && state.pos) {
          const stepDirs: Array<[number, number]> = [[3, 0], [0, 3], [-3, 0], [0, -3]]
          const idx = ((loopSelect as any)._unclosableRot = (((loopSelect as any)._unclosableRot || 0) + 1) % 4)
          const [dx, dz] = stepDirs[idx]
          log(`коробка не закрывается при хп ${Math.round(state.health ?? 0)} — шаг на 3 бл. и повтор shelter(box)`)
          await act('goto', { x: Math.round(state.pos.x + dx), z: Math.round(state.pos.z + dz), range: 1, descent: false, maxFallHp: 0, timeoutSeconds: 6 }).catch(() => null)
          if (!died) {
            const bxRetry = await act('shelter', { mode: 'box' })
            const bxRetryStopped = String(bxRetry?.detail?.stopped || bxRetry?.detail?.why || '')
            if (!/в клетке стоит|клетка не закрывается/.test(bxRetryStopped)) {
              if (!died && (state.health ?? 20) <= 6) await act('wait', { seconds: 5 })
              return 'continue'
            }
          }
        }
        if (!died) {
          log(`коробка не встала (${bx2Stopped}) при хп ${Math.round(state.health ?? 0)} — сразу отхожу (flee), не стою в refuge`)
          await act('flee', { timeoutSeconds: 10, safeDist: 20, reason: 'клетка не закрывается при критическом хп — отрыв' }).catch(() => null)
        }
        return 'continue'
      }
    }
    const hasCoverBlocks2 = typeof have !== 'function' ||
      have(/^(netherrack|cobblestone|cobbled_deepslate|blackstone|dirt|coarse_dirt|basalt|polished_basalt|soul_sand|soul_soil|polished_blackstone_bricks|cracked_polished_blackstone_bricks|stone|deepslate|andesite|diorite|granite|tuff)$/) >= 4
    if (!died && burrow.reason !== 'no-soft-seal-block' && hasCoverBlocks2) await act('refuge', { minHp: 16, maxSeconds: 30, stayIn: true, why: 'критическое хп под огнём — укрытие перед возвратом' })
    if (!died && (state.health ?? 20) <= 6) await act('wait', { seconds: 5 })
    return 'continue'
  }
  return { need, s }
}

async function loopNetherThreat (loop: CampaignTurn): Promise<void> {
  // Граф молчит из-за угрозы (intelligence.select: threatLevel ≥ 2) — не повод идти домой: путь к порталу под
  // ифритами рвёт тактика и тело гибнет на ходу (s1-post01b 06.10). Ифриты, а стержни нужны — бой у спавнера;
  // иначе короткое ожидание, пока тактика не снимет угрозу.
  loop.netherThreatWaits++
  setStage('-')
  // У спавнера (в 24 бл. по памяти) угроза — это ифриты, даже если sit.fight их не перечислил: бой ведёт blaze, а не тактика
  // (s1-post21hole 06.10: навык вернулся по времени с 3 стержнями, кампания ждала тактику у спавнера — смерть).
  const spMem = memorySnapshot?.places?.['спавнер блейзов']
  const nearSpawner = !!(spMem && state.pos && dim() === 'the_nether' && Math.hypot(spMem.x - state.pos.x, spMem.z - state.pos.z) <= 24 && Math.abs(spMem.y - state.pos.y) <= 24)
  const blazes = (sit.fight?.order || []).some(o => o && o.name === 'blaze') || nearSpawner
  // W75 (w74-l3-fullrun slot-2@56m): blaze bailed on noRegenLowHpNoFr (hp=10, food=17, 0 food, !FR), then
  // loopNetherThreat re-invoked stageRun('nether') 19x in a row (instant return on <12hp/0 food) while standing
  // exposed in Blaze fire until ne_recover DIED. Never intercept into Blaze fight when !FR && 0 food && (hp<=12 || food<18).
  const hasFr = typeof fireResReady === 'function' && fireResReady()
  const hasFood = typeof FOOD !== 'undefined' ? have(FOOD) > 0 : (typeof foodUnits === 'function' && foodUnits() > 0)
  const noFoodNoFr = !hasFr && !hasFood && ((state.health ?? 20) <= 12 || (state.food ?? 20) < 18)
  // W180 (w179-l3 s1@105м): без огнестойкости (FR=0) не перехватываем активный поиск бастиона (FindBastions)
  // в бой у спавнера, пока бастион ещё ищется и жемчуг не собран!
  const bastionSearchStarted = (typeof bastionSearchRuns === 'number' && bastionSearchRuns > 0) ||
    (typeof bastionSearchSeconds === 'number' && bastionSearchSeconds > 0)
  const noFrBastionOpen = !hasFr && (typeof pearlsNow === 'function' ? pearlsNow() : 0) < eyesWant() &&
    bastionSearchStarted && typeof bastionSearchWanted === 'function' && bastionSearchWanted()
  if (blazes && rodsWanted() && !bastionPearlsPending() && !noFrBastionOpen && known.fortress && fightReady() && !noFoodNoFr && !(require('../stages/nether') as typeof import('../stages/nether')).blazeFrPaused()) {
    log('ифриты рядом, стержни нужны — бой у спавнера, а не путь домой')
    setStage('nether')
    try { await stageRun('nether')() } catch (e) { if (e.stopCampaign) throw e; log(`бой у спавнера: ${e.message}`) }
  } else if (dim() === 'the_nether' && known.netherPortal && state.pos && Math.hypot(known.netherPortal.x - state.pos.x, known.netherPortal.z - state.pos.z) <= 6 &&
    !rodsWanted() && have('ender_eye') + have('ender_pearl') >= eyesWant()) {
    // У портала домой, всё собрано — угроза не повод ждать: вход в портал и есть уход (s1-LG-10 06.10: 5 стержней, 10 очей,
    // «прервано у портала», 7 мин ожидания тактики у рамы — смерть).
    log('у портала домой, всё собрано — ухожу через портал, не жду тактику')
    await act('portal', { mode: 'enter', timeoutSeconds: 60 })
  } else if (process.env.ND_BLZ_RETRACE === '1' && nearSpawner && known.netherPortal && !rodsWanted() && (state.health ?? 20) >= 10 &&
      carriedExitEyes() >= Math.min(eyesWant(), EYES_NEED)) {
    log('у спавнера всё собрано — отхожу к своему порталу')
    await returnFromNether()
  } else if (dim() === 'the_nether' && gameClock.now() - blazeDugInAt < 300000 && !rodsWanted()) {
    // В яме у спавнера после «набрал» граф молчит из-за угрозы (ифриты видны в открытый верх), а ожидание кончалось шарами
    // после конца FR (s1-LL-6 06.10: 5 стержней, яма без крышки, «жду её конца» — смерть). Очи — крафт в рюкзаке прямо в
    // яме; готово — домой ходом (у спавнера план идёт штреком, expoMul).
    const eyes = STAGES.find(s => s.name === 'eyes')
    if (eyes?.needed()) {
      log('в яме у спавнера: крафт очей, не жду тактику')
      await eyes.run()
    } else {
      log('в яме у спавнера, всё собрано — домой, не жду тактику')
      setBlazeDugInAt(-Infinity)
      await returnFromNether()
    }
  } else if (nearSpawner && !rodsWanted() && loop.netherThreatWaits <= 2 && gameClock.now() - blazeDugInAt > 60000) {
    // Стержни набраны, а у спавнера ифриты — в толщу, а не ждать тактику (s1-LE-4 06.10: 5 стержней на 5-й мин, затем LastStand/
    // BlockOff у спавнера — смерть через секунды).
    const burrow = shouldBurrowInNether({ why: 'стержни набраны — ухожу от ифритов', requireThreat: false })
    if (burrow.allow) {
      log('стержни набраны, у спавнера ифриты — закапываюсь')
      const cover = await act('ne_burrow', { why: 'стержни набраны — ухожу от ифритов', ...(burrow.sealBlock ? { item: burrow.sealBlock, preferSoft: true } : {}) })
      if (cover.detail?.sealed) { setBlazeDugInAt(gameClock.now()); markSealedBurrow() }
    }
  } else {
    if (sit.inLava) {
      log('в Аду угроза в лаве — уступаю выходу из лавы')
      await act('escape_fire')
      return
    }
    const hpNow = state.health ?? 20
    if (loop.netherThreatWaits === 1) loop.threatHp0 = hpNow
    const tacticAction = String(state.tactics?.action || '')
    const tacticsHolding = state.tactics?.active === true && !!tacticAction && tacticAction !== 'None'
    const activeNetherFoe = (sit.fight?.order || []).some(o => o && /^(blaze|ghast|piglin|piglin_brute|hoglin|wither_skeleton|zombified_piglin|skeleton|magma_cube)$/.test(o.name))
    const heavyNetherFoe = (sit.fight?.order || []).some(o => o && /^(piglin_brute|wither_skeleton|hoglin|blaze)$/.test(o.name))
    const unarmored = !goldOn()
    const losingHp = hpNow <= loop.threatHp0 - 2
    // W12-1b: уже закрыт в герметичной норе (shelter / ne_burrow) и видимых врагов нет — не вылезать наружу под пиглинов!
    // W75: при 0 еды без FR в закрытой норе (врагов 0, хп не падает) тоже не ломаем укрытие, ждём спада угрозы для отхода.
    if (inSealedBurrow() && (sit.foes ?? 0) === 0 && !losingHp && (hpNow >= 12 || noFoodNoFr)) {
      log('в Аду угроза, но я уже закрыт в норе (врагов 0) — укрытие не ломаю, жду 2 с')
      await act('wait', { seconds: 2 })
      return
    }
    const recentSafeBurrow = loop.netherThreatWaits > 1 && gameClock.now() < loop.threatBurrowAt && !losingHp && hpNow > 10
    // W9-1a: без золотой брони, при низком хп (<=12), потере хп или без активного рефлекса тактики НИКОГДА не замирать в wait 1с
    // (wave8-ab слоты 1 и 4: оба погибли от пиглинов прямо во время «короткий опрос 1 с» на первом же ожидании!).
    const mustActNow = !recentSafeBurrow && (
      unarmored ||
      hpNow <= 12 ||
      noFoodNoFr ||
      losingHp ||
      !tacticsHolding ||
      (loop.netherThreatWaits >= 2 && (gameClock.now() >= loop.threatBurrowAt || activeNetherFoe || sit.foes > 0))
    )
    if (mustActNow) {
      if (blazes && rodsWanted() && noFoodNoFr) {
        log(`ифриты рядом, но еды 0 и без огнестойкости (хп ${Math.round(hpNow)}, сытость ${Math.round(state.food ?? 0)}) — в бой у спавнера не иду, укрываюсь для отхода`)
      }
      const hpDisp = (h => h > 0 && h < 1 ? 1 : Math.round(h))(hpNow)
      // W184 + W185 (w183-l25 s3@24.1м wither; w184-l3 s3@55.5м unarmored melee piglin на y=36 < 38):
      // при ранении (hp<=12) и смертельном melee-враге (wither/brute/hoglin/zoglin в <=5 бл., либо на низком горизонте y<38 без брони против ближнего !ranged piglin <=4 бл.) сразу flee!
      const initOrder = sit.fight?.order || []
      const initFirst = sit.fight?.first || sit.first || {}
      const initBrute = initFirst.name === 'piglin_brute' || initOrder.some((o: any) => o && o.name === 'piglin_brute')
      const initPiglin = initFirst.name === 'piglin' || initOrder.some((o: any) => o && o.name === 'piglin')
      const pointBlankLethalMelee = (hpNow <= 12 && initOrder.some((o: any) =>
        o && /^(wither_skeleton|piglin_brute|hoglin|zoglin)$/.test(o.name) && (o.dist ?? 99) <= 5)) ||
        (unarmored && hpNow <= 12 && y() < 38 && initOrder.some((o: any) => o && o.name === 'piglin' && !o.ranged && (o.dist ?? 99) <= 4))
      if (pointBlankLethalMelee) {
        log(`в Аду угроза в упор при малом хп (${hpDisp} <= 12) — сразу отрыв (flee), не стою в ne_burrow`)
        await act('flee', { timeoutSeconds: 10 })
        loop.threatHp0 = state.health ?? 20
        return
      }
      // W204 (w203-l25/s4@14.7m 3 gold blocks hp 17->0 in ne_burrow on blackstone; w203-l25/s1@15.1m Brute hp 20->7->0;
      // w203-l3/s3@58.9m Piglin hp 13->0 in ne_burrow): against Brute OR angry Piglin while damaged/losingHp (hp<=18),
      // seal instant 0.4s shelter(box) FIRST (if >=6 blocks & cell clear) instead of slow blackstone ne_burrow!
      // Preserves W12-1b (hp=20 calm 3 piglins -> ne_burrow -> shelter(box)) and W191-3 (Hoglin).
      const preBlocksNe = typeof have === 'function'
        ? have(/^(cobblestone|cobbled_deepslate|netherrack|blackstone|basalt|polished_basalt|dirt|stone|andesite|diorite|granite|tuff|sandstone|nether_bricks|polished_blackstone_bricks|cracked_polished_blackstone_bricks)$|_planks$/)
        : 0
      const preMobInCell = (!initFirst.ranged && Number.isFinite(initFirst.dist) && initFirst.dist <= 1.9) ||
        initOrder.some((o: any) => o && !o.ranged && Number.isFinite(o.dist) && o.dist <= 1.9)
      if (!sit.inLava && (initBrute || (initPiglin && (losingHp || hpNow <= 18)))) {
        if (preBlocksNe >= 6 && !preMobInCell) {
          log(`в Аду ${initBrute ? 'брут' : 'злые пиглины'} (хп ${hpDisp}) — ставлю мгновенную shelter(box) ДО медленного ne_burrow`)
          const shFast = await act('shelter', { mode: 'box' }).catch(() => null)
          if (died || dim() !== 'the_nether') return
          if (shFast?.detail?.sealed === true) {
            markSealedBurrow()
            loop.threatBurrowAt = gameClock.now() + 15000
            loop.threatHp0 = state.health ?? 20
            return
          }
        }
        if (initBrute && !died && dim() === 'the_nether') {
          log(`в Аду брут (хп ${hpDisp}) — коробка не встала, рву дистанцию (flee), без ne_burrow и боя`)
          await act('flee', { timeoutSeconds: 10, safeDist: 16 })
          loop.threatHp0 = state.health ?? 20
          return
        }
      }
      const burrow = shouldBurrowInNether({ why: 'угроза в Аду — закрываюсь от ударов', requireThreat: false })
      let burrowMeleeDanger = false
      if (burrow.allow) {
        loop.threatBurrowAt = gameClock.now() + 10000
        log(`в Аду угроза (${unarmored ? 'без золотой брони, ' : ''}тактика ${tacticAction || '?'}, ход ${loop.netherThreatWaits}, хп ${Math.round(loop.threatHp0)} → ${hpDisp}) — закрываюсь в толще`)
        const br = await act('ne_burrow', { why: 'угроза в Аду — закрываюсь от ударов', ...(burrow.sealBlock ? { item: burrow.sealBlock, preferSoft: true } : {}) })
        loop.threatHp0 = state.health ?? 20
        if (br?.detail?.ok === true && br?.detail?.sealed !== false) { markSealedBurrow(); return }
        if (br?.detail?.meleeTooClose || br?.detail?.danger) burrowMeleeDanger = true
        if (died || dim() !== 'the_nether') return
        // W12-1b: во время ne_burrow рефлекс/answerThreat уже мог закрыть и вылечить тело через boxAndDown → shelter depth:3
        // (слот 3 L774–777: нора закрыта на y=30, hp=20, но старый код не переспросил sense() и вылез в fight на 3 пиглинов).
        await sense()
        if (died || dim() !== 'the_nether') return
        // W12-1b + W181 (w180-l25 s4@51.5м: ne_burrow прерван с уроном hp 20→18, но старый inSealedBurrow() соврал
        // «уже закрыт в норе» и оставил стоять под ударами): при уроне/meleeTooClose старому флагу норы не верим!
        const tookHitInBurrow = (state.health ?? 20) < hpNow
        if (!burrowMeleeDanger && !tookHitInBurrow && (inSealedBurrow() || (sit.work && sit.work.sealed === true))) {
          loop.threatBurrowAt = gameClock.now() + 15000
          loop.threatHp0 = state.health ?? 20
          log('в Аду угроза: уже закрыт в норе — наружу на бой не вылезаю')
          return
        }
        if (tookHitInBurrow) burrowMeleeDanger = true
      }
      if (died || dim() !== 'the_nether') return
      const hpAfter = state.health ?? 20
      const hpAfterDisp = (h => h > 0 && h < 1 ? 1 : Math.round(h))(hpAfter)
      const orderAfter = sit.fight?.order || []
      const foesAfter = sit.foes ?? 0
      const activeAfter = orderAfter.some(o => o && /^(blaze|ghast|piglin|piglin_brute|hoglin|wither_skeleton|zombified_piglin|skeleton|magma_cube)$/.test(o.name))
      const heavyAfter = orderAfter.some(o => o && /^(piglin_brute|wither_skeleton|hoglin|blaze)$/.test(o.name))
      const hoglinAfter = orderAfter.some(o => o && /^(hoglin|zoglin)$/.test(o.name))
      const piglinsAfter = orderAfter.filter(o => o && o.name === 'piglin').length
      const rangedAfter = orderAfter.some(o => o && o.ranged)
      if (foesAfter === 0 && !activeAfter) {
        loop.threatHp0 = hpAfter
        log('в Аду угроза: видимых врагов больше нет — бой не начинаю')
        return
      }
      if (!burrowMeleeDanger && burrow.allow && !sit.inLava && y() >= 38 && (piglinsAfter >= 2 || rangedAfter || heavyAfter)) {
        // W200 (w199-l25/s2@5.7m Skeleton: ne_burrow -> boxAndDown -> refuge ran open "бегство" hp 20->0 in 40.9s!):
        // for non-hoglin threats in Nether, seal fast shelter(box) directly instead of open boxAndDown/refuge!
        // Preserves W191-3 Hoglin path (boxAndDown -> shelter(box) -> shelter(enter)).
        const neThreatBlocks = typeof have === 'function'
          ? have(/^(cobblestone|cobbled_deepslate|netherrack|blackstone|basalt|polished_basalt|dirt|stone|andesite|diorite|granite|tuff|sandstone|nether_bricks|polished_blackstone_bricks|cracked_polished_blackstone_bricks)$|_planks$/)
          : 0
        const neMobClose = orderAfter.some(o => o && !o.ranged && Number.isFinite(o.dist) && o.dist <= 1.9)
        if (!hoglinAfter) {
          if (neThreatBlocks >= 6 && !neMobClose) {
            log('в Аду угроза (не хоглин): закрываюсь быстрой shelter(box), не открытым boxAndDown/refuge')
            const shNe = await act('shelter', { mode: 'box' }).catch(() => null)
            if (shNe?.detail?.sealed && !died) {
              markSealedBurrow()
              loop.threatBurrowAt = gameClock.now() + 15000
              loop.threatHp0 = state.health ?? 20
              return
            }
          }
          if (!died && dim() === 'the_nether') {
            await act('flee', { timeoutSeconds: 10, safeDist: 16 })
            loop.threatHp0 = state.health ?? 20
          }
          return
        }
        if (await boxAndDown('в Аду угроза — коробка и вниз от толпы/стрелков')) {
          loop.threatBurrowAt = gameClock.now() + 15000
          loop.threatHp0 = state.health ?? 20
          return
        }
        if (died || dim() !== 'the_nether') return
        // W191 (w190-l3/s2@46.7m Hoglin on y=47): ne_burrow unsealed + boxAndDown refuge:CORNERED -> open flee(10)
        // dropped hp 16->0 from Hoglin knockback! A Hoglin's 1.4x1.4 hitbox cannot enter a 1x1 pit or breach a sealed
        // box: try instant 0.4s shelter(box) then 2-deep 1x1 shelter(enter) at safe y>=42 BEFORE open flee!
        const hpAfterBox = state.health ?? 20
        const coverBlocksHog = typeof have === 'function'
          ? have(/^(cobblestone|cobbled_deepslate|netherrack|blackstone|basalt|dirt|stone|andesite|diorite|granite|tuff|sandstone)$|_planks$/)
          : 0
        if (hoglinAfter && !sit.inLava && hpAfterBox >= 8) {
          if (coverBlocksHog >= 6) {
            log(`в Аду хоглин (хп ${Math.round(hpAfterBox)}): boxAndDown не закрылся — ставлю быструю коробку (box)`)
            const shHog = await act('shelter', { mode: 'box' }).catch(() => null)
            if (died || dim() !== 'the_nether') return
            if (shHog?.detail?.sealed === true) {
              markSealedBurrow()
              loop.threatBurrowAt = gameClock.now() + 15000
              loop.threatHp0 = state.health ?? 20
              return
            }
          }
          if (y() >= 42 && typeof have === 'function' && have(/_pickaxe$/) > 0 && (state.health ?? 20) >= 8) {
            log(`в Аду хоглин (y ${Math.round(y())}, хп ${Math.round(state.health ?? 0)}): коробка не встала — копаю 1×1 яму (enter depth:2), куда хоглин не пролезает`)
            const pitHog = await act('shelter', { mode: 'enter', depth: 2, torch: false }).catch(() => null)
            if (died || dim() !== 'the_nether') return
            if (pitHog?.detail?.sealed === true) {
              markSealedBurrow()
              loop.threatBurrowAt = gameClock.now() + 15000
              loop.threatHp0 = state.health ?? 20
              return
            }
          }
        }
      } else if (!burrowMeleeDanger && burrow.allow && !sit.inLava && unarmored && hpAfter >= 10 &&
          (piglinsAfter >= 2 || rangedAfter || heavyAfter) &&
          !orderAfter.some((o: any) => o && (o.dist ?? 99) <= 4)) {
        // W185 (w184-l3 s3@55.5м: y=36 < 38, без золотой брони, ne_burrow не закрылся, flee вернул к пиглинам → DIED):
        // на низком горизонте (y<38, копать вниз в лаву нельзя) закрываемся 1-клеточной коробкой на месте вместо открытого бега!
        const shLow = await act('shelter', { mode: 'box' }).catch(() => null)
        if (died || dim() !== 'the_nether') return
        if (shLow?.detail?.sealed === true) {
          markSealedBurrow()
          loop.threatBurrowAt = gameClock.now() + 15000
          loop.threatHp0 = state.health ?? 20
          return
        }
      }
      const hpFinalNow = state.health ?? 20
      const hpFinalDisp = (h => h > 0 && h < 1 ? 1 : Math.round(h))(hpFinalNow)
      const bruteAny = initBrute || sit.first?.name === 'piglin_brute' || sit.fight?.first?.name === 'piglin_brute' ||
        orderAfter.some((o: any) => o && o.name === 'piglin_brute')
      if (!burrowMeleeDanger && !bruteAny && sit.armed && hpFinalNow >= 12 && !heavyAfter && !noFoodNoFr && !(unarmored && (piglinsAfter >= 2 || rangedAfter)) && (activeAfter || foesAfter > 0)) {
        log(`в Аду угроза — укрыться не вышло, отбиваюсь (хп ${hpFinalDisp})`)
        await act('fight', { timeoutSeconds: 15, retreatAtHealth: 8 })
      } else {
        log(`в Аду угроза — укрыться не вышло, отступаю от ударов (хп ${hpFinalDisp})`)
        await act('flee', hoglinAfter ? { timeoutSeconds: 12, safeDist: 20 } : { timeoutSeconds: 10 })
      }
      loop.threatHp0 = state.health ?? 20
      return
    }
    log(`в Аду угроза (тактика ${tacticAction || '?'}) — домой не иду, короткий опрос 1 с`)
    await act('wait', { seconds: 1 })
  }
}

export { loopSelect }

'use strict'
// Ход этапа: запуск, итог (готов / снят / частичный / пустой заход), пауза пустых заходов, телеметрия этапа.
import { only } from '../flags'
import { sleep } from '../rpc'
import { T0, manualControl, strategyExecuting, strategyTail, state, sit, died, barterRetryPending, setBarterRetryPending,
  setStage } from '../state'
import { telemetry, log } from '../log'
import { bag, dim } from '../queries'
import { sense, refresh, readMemory } from '../observe'
import { stageProgress } from '../stages/table'
import { barterFlow } from '../nether-plan'
import { act } from '../act'
import { recoverGuard } from '../guards'
import type { CampaignTurn, TurnFlow } from './turn'
import * as gameClock from '../../src/game-clock'

async function loopStage (loop: CampaignTurn, s: any, turn: number): Promise<TurnFlow> {
  const { fails, failureKey, failStage, resetPauses } = loop
  setStage(s.name)
  loop.lastStage = s.name
  log(`ход ${turn}: начинаю; рюкзак: ${bag()}`)
  const pauseName = process.env.ND_OW_PAUSE_CAUSE === '1' && dim() === 'overworld' ? s.pauseKey || s.name : s.name
  const attemptedKey = failureKey(pauseName)
  const before = stageProgress(s.name)
  const posBefore = state?.pos && Number.isFinite(state.pos.x) && Number.isFinite(state.pos.y) && Number.isFinite(state.pos.z)
    ? { x: state.pos.x, y: state.pos.y, z: state.pos.z } : null
  const wasSurface = !!(typeof sit !== 'undefined' && sit?.surface)
  const telStage = telemetry.on() ? { t0: gameClock.now(), wallT0: gameClock.wall.now(), before: telemetry.snapshot(state, sit), dead: died } : null
  let telStageErr = null
  let attemptInterrupted = false
  try {
    if (only) await recoverGuard()
    await s.run()
  } catch (e) {
    if (telStage) telStageErr = String(e.message).slice(0, 240)
    if (e.stopCampaign) throw e
    attemptInterrupted = !!e.strategyInterrupted
    log(`этап упал: ${e.message}`)
  }
  // Снятый директором исполнитель ещё идёт — без ожидания act цикла падал на его флагах (b6-5-1 14.10: FindBastions по
  // тайм-ауту 360 с, «домой за недостающим» → «прогон упал: STRATEGY_INTERRUPTED»).
  if (strategyExecuting) { log('снятая стратегия ещё сворачивается — жду её'); await strategyTail }
  if (manualControl) return 'break'
  await refresh()
  await sense()
  await readMemory()
  const off = !s.needed()
  const ok = off && s.done()
  const after = stageProgress(s.name)
  const progressed = s.progressed ? s.progressed() : Object.entries(after).some(([key, value]) => value > (before[key] || 0))
  const posAfter = state?.pos && Number.isFinite(state.pos.x) && Number.isFinite(state.pos.y) && Number.isFinite(state.pos.z)
    ? state.pos : null
  const movedDist = posBefore && posAfter
    ? Math.hypot(posAfter.x - posBefore.x, posAfter.y - posBefore.y, posAfter.z - posBefore.z) : 0
  const movedUp = posBefore && posAfter ? posAfter.y - posBefore.y : 0
  const movedDown = posBefore && posAfter ? posBefore.y - posAfter.y : 0
  const surfacedNow = !wasSurface && !!(typeof sit !== 'undefined' && sit?.surface)
  const climbProgress = dim() === 'overworld' && !died && (surfacedNow || movedUp >= 12)
  const streaks = (loop as any).tacticalStreaks || ((loop as any).tacticalStreaks = new Map())
  const streakKey = `${pauseName}:${attemptedKey}`
  if (attemptInterrupted || s.interrupted?.()) {
    const movedProgress = movedDist >= 6 || movedUp >= 2 || ((s.name === 'cast' || pauseName === 'DeepLavaPortal') && movedDown >= 1)
    if (off || progressed || movedProgress) {
      fails.delete(attemptedKey)
      streaks.delete(streakKey)
      if (off || progressed || climbProgress) {
        loop.lastProgressAt = gameClock.now()
        loop.netherRecoveryEmpty = 0
      }
    }
    log('навык прерван — новое наблюдение и план')
    if (process.env.ND_OW_PAUSE_CAUSE === '1' && dim() === 'overworld' && !off && !progressed && !movedProgress && !died && !attemptInterrupted && !s.retryHandled?.()) {
      const tacticalActive = !!(state?.tactics && ((state.tactics.threatLevel ?? 0) >= 1 || state.tactics.action)) ||
        (typeof sit !== 'undefined' && !!sit && ((sit.foes ?? 0) > 0 || !!sit.inWater || !!sit.inLava || !!sit.onFire))
      if (tacticalActive) {
        const nextStreak = (streaks.get(streakKey) || 0) + 1
        if (nextStreak >= 3) {
          streaks.delete(streakKey)
          failStage(pauseName, attemptedKey)
        } else {
          streaks.set(streakKey, nextStreak)
          log(`этап ${pauseName}: тактическое прерывание (${nextStreak}/3) — без паузы до повтора`)
        }
      } else {
        streaks.delete(streakKey)
        failStage(pauseName, attemptedKey)
      }
    }
    return 'continue'
  }
  streaks.delete(streakKey)
  if (telStage) {
    const snap = telemetry.snapshot(state, sit)
    telemetry.record({ level: 'stage', stage: s.name, turn, sec: Math.round((gameClock.now() - telStage.t0) / 100) / 10, wallSec: (gameClock.wall.now() - telStage.wallT0) / 1000, ok, off, progressed,
      error: telStageErr, death: died && !telStage.dead, sinceStart: Math.round((gameClock.now() - T0) / 1000), before: telStage.before, after: snap,
      gained: telemetry.delta(telStage.before, snap) })
  }
  if (!off && s.defer()) {
    log(`этап отложен (${s.name === 'food' ? 'ночь — охота с рассветом' : 'не сейчас'}); рюкзак: ${bag()}`)
    return 'continue'
  }
  log(`итог этапа: ${ok ? 'готов' : off ? 'снят без итога (сдан или нельзя)' : 'НЕ ГОТОВ'}; рюкзак: ${bag()}`)
  if (off) {
    fails.delete(attemptedKey)
    if (ok || progressed) loop.lastProgressAt = gameClock.now()
    if (ok) {
      log(`ВЕХА ${s.name}: готово в ${new Date().toTimeString().slice(0, 8)}, ${Math.round((gameClock.now() - T0) / 60000)} мин от запуска`)
    }
  } else if (progressed) {
    fails.delete(attemptedKey)
    loop.lastProgressAt = gameClock.now()
    log('частичный полезный результат — продолжаю без ожидания и отката')
  } else if (process.env.ND_NE_RECOVER !== '1' && s.name === 'bastion' && barterFlow.enabled() && barterRetryPending) {
    setBarterRetryPending(false)
    fails.delete(attemptedKey)
    log('бартер: золото есть — 15 с в закрытом укрытии и другой поиск, FR-гейт сохраняю')
    await act('ne_burrow', { why: 'бартер: смена торговцев' })
    await sleep(15000)
  } else if ((s.name === 'food' || s.name === 'wood') && dim() === 'overworld' && (surfacedNow || (!(typeof sit !== 'undefined' && sit?.surface) && movedUp >= 2)) && !died) {
    fails.delete(attemptedKey)
    if (climbProgress) loop.lastProgressAt = gameClock.now()
    log(`подъём к поверхности (${s.name}) продвинулся (+${Math.round(movedUp)} бл.) — продолжаю без паузы`)
  } else if (!s.retryHandled?.()) failStage(pauseName, attemptedKey)
  if (died) { log('умер — проверяю, какие ресурсы действительно потеряны'); resetPauses('смерть') }
}

export { loopStage }

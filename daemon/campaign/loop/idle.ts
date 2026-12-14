'use strict'
// Шага нет: крепость новым обзором, смена причины, ожидание в толще, домой из Ада, ночь поверху, смена места, ожидание.
import { only, NIGHT_DOWN2 } from '../flags'
import { state, sit, died, known, setStage, setNetherSearchFailure } from '../state'
import { log } from '../log'
import { dim } from '../queries'
import { refresh, sense, readMemory } from '../observe'
import { STAGES, OTHER_WORLD } from '../stages/table'
import { rodsWanted, netherRetryState } from '../nether-plan'
import { act } from '../act'
import { leaveWater, answerThreat, waitDugOut, inSealedBurrow } from '../danger'
import { nightGuard } from '../guards'
import { walkAway, returnFromNether } from '../travel'
import { toSurface } from '../underground'
import { continueFortressChoice, changeNetherCause, shouldBurrowInNether } from '../nether-trip'
import { craft, ensurePick } from '../kit'
import type { CampaignTurn, TurnFlow } from './turn'
import * as gameClock from '../../src/game-clock'
import { have, FOOD, RAW } from '../queries'

// ND_BLZ_CONT_CAUSE=1: обзор «advance», вернувший «точки исчерпаны» без попытки, не повторяется с того же места при том же запасе:
// причина повтора netherRetryState меняется от действия тактики и состава мобов вокруг, и проба шла тысячами вызовов по 0 с
// (bz06-s18-2 21.10: 2194 advance с одной клетки, bz06-s19-2 — 4993, bz07-s17-3 — 3550). Новое место (≥ 4 бл.) или запас — снова.
let emptyProbe: { x: number; y: number; z: number; supply: string } | null = null
const supplyKey = () => JSON.stringify([have(/^(stone|iron|diamond|netherite)_pickaxe$/), have(/^(cobblestone|blackstone|netherrack|nether_bricks)$/) >= 16])
const sameEmptyProbe = () => process.env.ND_BLZ_CONT_CAUSE !== '0' && !!emptyProbe && !!state.pos &&
  Math.hypot(state.pos.x - emptyProbe.x, state.pos.y - emptyProbe.y, state.pos.z - emptyProbe.z) < 4 && supplyKey() === emptyProbe.supply

async function loopIdle (loop: CampaignTurn, need: any[], turnStart: number): Promise<TurnFlow> {
  const { fails, failureKey, cooling, resetPauses } = loop
  setStage('-')
  if ((sit.inLava || sit.onFire) && !died) {
    const nowMs = gameClock.now()
    const recentFireEsc = (loopIdle as any)._fireEscAt || 0
    const netherBurnCover = dim() === 'the_nether' && !sit.inLava && sit.onFire &&
      ((sit.foes ?? 0) > 0 || (state.tactics?.threatLevel ?? 0) >= 1 || (nowMs - recentFireEsc < 12000))
    if (netherBurnCover) {
      log('в Аду в огне (idle) — закрываюсь коробкой и лечусь вместо повторного escape_fire')
      await act('shelter', { mode: 'box' })
      if (!died) await act('refuge', { minHp: 16, maxSeconds: 30, stayIn: true, why: 'в Аду в огне (idle) — коробка и отхил' })
      return 'continue'
    }
    if (!sit.inLava && sit.onFire) (loopIdle as any)._fireEscAt = nowMs
    log(`${sit.inLava ? 'в лаве' : 'в огне'} (idle) — уступаю выходу из огня/тактике`)
    await act('escape_fire')
    if (!died && !sit.inWater) await act('wait', { seconds: 1 })
    return 'continue'
  }
  // W16-3a (Slot 1): никогда не ждать под водой в idle — немедленно выходить из воды/под потолком.
  if (sit.inWater && !died && dim() === 'overworld') {
    log('в воде (idle) — не жду, выхожу из воды / под потолком')
    await leaveWater()
    return 'continue'
  }
  // W21 (w20-l2-ow slot-2) + W35 (w34-l3-fullrun slot-1@62.1m suffocated in gravel column):
  // никогда не ждать в idle при завале (sit.buried); если после waitDugOut всё ещё завален
  // (гравий/песок сыплется сверху на ту же клетку), сразу шагнуть/прокопаться 2 бл. вбок из-под колонны!
  if (sit.buried && !died && dim() === 'overworld' && typeof waitDugOut === 'function') {
    log('завалило (idle) — не жду, освобождаюсь (waitDugOut)')
    await waitDugOut()
    if (!died && typeof sense === 'function') await sense()
    const posKey = state.pos ? `${Math.round(state.pos.x)},${Math.round(state.pos.y)},${Math.round(state.pos.z)}` : '0'
    const streak = (loopIdle as any)._buriedKey === posKey ? ((loopIdle as any)._buriedStreak || 0) + 1 : 1
    ;(loopIdle as any)._buriedKey = sit.buried ? posKey : ''
    ;(loopIdle as any)._buriedStreak = sit.buried ? streak : 0
    if (!died && sit.buried && streak >= 2) {
      log('после повторного waitDugOut всё ещё завален (сыпучая колонна) — ухожу вбок из-под завала')
      for (const dir of ['east', 'south', 'west', 'north']) {
        if (died || !sit.buried) break
        const t = await act('tunnel', { direction: dir, length: 2, torchEvery: 0, timeoutSeconds: 12 })
        if (!died && typeof sense === 'function') await sense()
        if ((t && t.detail && ((t.detail.walked ?? 0) >= 1 || (t.detail.dug ?? 0) >= 2)) || !sit.buried) break
      }
      if (!died && sit.buried) await act('flee', { timeoutSeconds: 5 })
      if (!sit.buried) { ;(loopIdle as any)._buriedKey = ''; ;(loopIdle as any)._buriedStreak = 0 }
    }
    return 'continue'
  }
  ;(loopIdle as any)._buriedKey = ''
  ;(loopIdle as any)._buriedStreak = 0
  // W19 (w18-l2-ow slot-2): под землёй потерян верстак и <4 досок, а кирке осталось <80 ударов —
  // забрать видимый верстак или подняться за деревом днём, пока кирка не сломалась!
  if (dim() === 'overworld' && !sit.surface && !died && !sit.night && !sit.dusk && typeof have === 'function') {
    const missingTableWood = !have('crafting_table') && have(/_planks$/) + 4 * have(/_log$|_stem$/) < 4
    if (missingTableWood && have(/_pickaxe$/) > 0 && Number.isFinite(sit.pickLeft) && sit.pickLeft < 80) {
      log(`под землёй без верстака и досок (кирке ~${sit.pickLeft} уд.) — забираю верстак или поднимаюсь за деревом, пока кирка цела`)
      await act('mine', { block: 'crafting_table', count: 1, radius: 12, dry: true, timeoutSeconds: 20 })
      await refresh()
      if (!have('crafting_table') && !died) {
        if (await toSurface()) {
          await act('mine', { block: 'any_log', count: 4, radius: 48, dry: true, timeoutSeconds: 90 })
          await refresh()
        }
      }
      return 'continue'
    }
  }
  const upNeed = dim() === 'the_nether' ? STAGES.filter(x => !(only && !only.includes(x.name)) && !OTHER_WORLD.has(x.name) && x.needed()) : []
  const blockedSearch = fails.get(failureKey('nether'))
  // Закрытый повтор поиска нуждается в собственном ходе к следующему наблюдаемому месту.
  if (dim() === 'the_nether' && known.fortress && rodsWanted() && blockedSearch?.observed !== undefined && process.env.ND_FORTRESS_FRONTIER !== '0') {
    const cause = netherRetryState(blockedSearch.origin)
    if (blockedSearch.frontier !== cause && !sameEmptyProbe()) {
      const advPos0 = state.pos && { x: state.pos.x, y: state.pos.y, z: state.pos.z }
      const probe = await act('fortress', { mode: 'advance', timeoutSeconds: 90 })
      const stoppedCause = netherRetryState(blockedSearch.origin)
      await refresh()
      await readMemory()
      const advMoved = advPos0 && state.pos ? Math.hypot(state.pos.x - advPos0.x, state.pos.y - advPos0.y, state.pos.z - advPos0.z) : 0
      // W72 (w71-l3-fullrun slot-3, 13 562 lines): a 0-move, 0-frontierTried `fortress mode=advance` when !cooling('nether')
      // must ALWAYS set emptyProbe + blockedSearch.frontier and fall through instead of spinning 6,700x/min!
      const zeroAdvance = advMoved < 1 && !(probe.detail?.frontierTried > 0)
      emptyProbe = state.pos && (zeroAdvance || (probe.status === 'done' && probe.detail?.frontierExhausted && !(probe.detail?.frontierTried > 0)))
        ? { x: state.pos.x, y: state.pos.y, z: state.pos.z, supply: supplyKey() } : null
      // Ифриты или спавнер видны с места. Открываем ровно одну переоценку этапа:
      // он заново проверит цели и боеготовность, а emptyProbe не даст повторить обзор.
      const blazeHandover = process.env.ND_BLAZE_SEEN !== '0' && probe.detail?.blazes?.seen > 0 &&
        probe.detail?.hops?.some(h => h?.handover)
      if (zeroAdvance && probe.status === 'done' && !died && dim() === 'the_nether' && (blazeHandover || probe.detail?.spawners?.length)) {
        fails.delete(failureKey('nether'))
        setNetherSearchFailure(null)
        return 'continue'
      }
      if (!zeroAdvance && (!cooling({ name: 'nether' }) || (probe.status === 'done' && probe.detail?.frontierTried > 0))) return 'continue'
      blockedSearch.frontier = stoppedCause
      log(probe.detail?.frontierExhausted ? 'крепость: доступные видимые точки обзора исчерпаны; та же недоступная цель не повторяется'
        : `крепость: новый обзор не выполнен (${probe.code || probe.status}); повтор после смены причины`)
    }
  }
  if (await continueFortressChoice(null, blockedSearch)) return 'continue'
  if ((process.env.ND_NE_RECOVER === '1' || process.env.ND_NE_NO_GIVEUP === '1') && dim() === 'the_nether') {
    if (loop.watchdogRecoveredThisTurn) return 'continue'
    let progressed = false
    const ok = await changeNetherCause(why => { progressed = true; resetPauses(why); loop.lastProgressAt = gameClock.now(); loop.netherRecoveryEmpty = 0 })
    if (!ok) return 'break'
    if (!progressed && !died && dim() === 'the_nether') {
      loop.netherRecoveryEmpty = (loop.netherRecoveryEmpty ?? 0) + 1
      const emptyN = loop.netherRecoveryEmpty
      const solidBlocksNow = () => have(/^(cobblestone|cobbled_deepslate|netherrack|blackstone|dirt|stone|andesite|diorite|granite|tuff|basalt|nether_bricks)$|_planks$/)
      // W67 (w66-l3-fullrun slot-1@11..16.3m, Nether@11m record killed on floating portal platform (1,73,6)
      // with 0 solid blocks while carrying oak_log+stripped_oak_log!): convert carried logs/stems into planks
      // for portal floor / bridging, then retry portal enter or physical bridge/tunnel/unstuck breakout!
      const blocksBefore = solidBlocksNow()
      if (blocksBefore < 8 && typeof craft === 'function') {
        for (const [item, cnt] of Object.entries(state.inventory || {})) {
          if (/_(log|stem|wood|hyphae)$/.test(item) && Number(cnt) > 0 && !died) {
            const target = item.replace(/^stripped_/, '').replace(/_(log|stem|wood|hyphae)$/, '_planks')
            await craft(target, Number(cnt) * 4)
            await refresh()
          }
        }
      }
      const blocksAfter = solidBlocksNow()
      if (!died && blocksAfter >= blocksBefore + 4) {
        log(`восстановление Ада (idle): переработал брёвна в доски (${blocksBefore} → ${blocksAfter} блоков) для пола портала / моста`)
        if (known.netherPortal && state.pos &&
            Math.hypot(known.netherPortal.x - state.pos.x, known.netherPortal.z - state.pos.z) <= 6) {
          await act('portal', { mode: 'enter', noGiveupReturn: true, timeoutSeconds: 90 })
          await refresh()
        }
        loop.netherRecoveryEmpty = 0
        resetPauses('получил строительные блоки (доски) в Аду')
        loop.lastProgressAt = gameClock.now()
        return 'continue'
      }
      // W74 (w73-l3-fullrun slot-1@73m, hp=6..7 food=0 foes=0 oscillating 3 bl. until 12-cycle blocker):
      // allow physical breakout down to hp>=5 when calm (foes===0) and aim toward known.netherPortal when hungry/low-hp!
      const breakoutHpOk = (state.health ?? 20) >= 12 || ((state.health ?? 20) >= 5 && (sit.foes ?? 0) === 0)
      if (!died && dim() === 'the_nether' && emptyN >= 2 && emptyN % 2 === 0 && state.pos && breakoutHpOk) {
        const pos0 = { x: state.pos.x, y: state.pos.y, z: state.pos.z }
        const cardinals: Array<[string, number, number]> = [['north', 0, -1], ['east', 1, 0], ['south', 0, 1], ['west', -1, 0]]
        let [dir, vx, vz] = cardinals[Math.floor(emptyN / 2) % cardinals.length]
        const portalHome = known.netherPortal && Number.isFinite(known.netherPortal.x) && Number.isFinite(known.netherPortal.z) ? known.netherPortal : null
        if (portalHome && ((state.food ?? 20) <= 6 || (state.health ?? 20) < 12) && emptyN === 2) {
          const pdx = portalHome.x - pos0.x, pdz = portalHome.z - pos0.z
          if (Math.hypot(pdx, pdz) >= 4) {
            if (Math.abs(pdx) >= Math.abs(pdz)) { dir = pdx > 0 ? 'east' : 'west'; vx = pdx > 0 ? 1 : -1; vz = 0 }
            else { dir = pdz > 0 ? 'south' : 'north'; vx = 0; vz = pdz > 0 ? 1 : -1 }
          }
        }
        try {
          if (portalHome && ((state.food ?? 20) <= 6 || (state.health ?? 20) < 12) && emptyN === 4 && have(/_pickaxe$/) > 0) {
            log(`восстановление Ада (idle #${emptyN}): закрытый штрек к порталу ${portalHome.x},${portalHome.y},${portalHome.z} при голоде/малом хп`)
            await act('nether_tunnel', { x: portalHome.x, y: portalHome.y, z: portalHome.z, radius: 4, timeoutSeconds: 90 })
          } else if (blocksAfter >= 4) {
            log(`восстановление Ада (idle #${emptyN}): пробую выход мостом (${dir}, ${blocksAfter} блоков)`)
            await act('goto', { x: Math.round(pos0.x + vx * 16), y: Math.round(pos0.y), z: Math.round(pos0.z + vz * 16), range: 3, bridge: true, timeoutSeconds: 45 })
          } else if (have(/_pickaxe$/) > 0) {
            log(`восстановление Ада (idle #${emptyN}): пробую физический выход (${emptyN >= 6 ? 'dig_down' : 'tunnel'} ${dir})`)
            if (emptyN >= 6) {
              await act('dig_down', { mode: 'stairs', depth: 4, direction: dir, maxFallHp: 0, timeoutSeconds: 45 })
            } else {
              await act('tunnel', { direction: dir, length: 6, torchEvery: 0, timeoutSeconds: 45 })
            }
          }
          await refresh()
          const movedNow = state.pos ? Math.hypot(state.pos.x - pos0.x, state.pos.y - pos0.y, state.pos.z - pos0.z) : 0
          if (!died && dim() === 'the_nether' && movedNow < 2) {
            await act('unstuck', {})
            await refresh()
          }
        } catch (e: any) {
          if (e && e.stopCampaign) throw e
          log(`восстановление Ада (idle #${emptyN}): физический выход прерван (${String((e && e.message) || e).slice(0, 90)})`)
        }
        const movedFinal = state.pos ? Math.hypot(state.pos.x - pos0.x, state.pos.y - pos0.y, state.pos.z - pos0.z) : 0
        if (!died && (dim() !== 'the_nether' || movedFinal >= 2.5 || solidBlocksNow() > blocksAfter)) {
          log(`восстановление Ада (idle): физический выход сработал (сдвиг ${movedFinal.toFixed(1)} бл., измерение ${dim()})`)
          loop.netherRecoveryEmpty = 0
          resetPauses('выход из тупика в Аду')
          loop.lastProgressAt = gameClock.now()
          return 'continue'
        }
      }
      if ((loop.netherRecoveryEmpty ?? 0) >= 12) {
        log('БЛОКЕР: Ад — 12 циклов восстановления подряд без прогресса; завершаю')
        return 'break'
      }
    }
    return 'continue'
  }
  const safeBurrow = (why: string) => {
    const activeThreat = (sit.foes ?? 0) > 0 || (state.tactics?.threatLevel ?? 0) >= 2 || ((sit.fight?.order?.length ?? 0) > 0)
    if (!activeThreat) return { allow: false, sealBlock: null as string | null }
    if (typeof shouldBurrowInNether === 'function') return shouldBurrowInNether({ why, requireThreat: true })
    return { allow: true, sealBlock: null as string | null }
  }
  const trySurfaceOrWalk = async (walkDist: number) => {
    const enclosedNoPick = () => dim() === 'overworld' && !sit.surface && !died &&
      typeof have === 'function' && have(/_pickaxe$/) === 0 &&
      (sit.work?.sealed === true || (sit.work?.walls ?? 0) >= 3)
    // W31 (w30-l3-fullrun slot-2@148.3m): trapped in a dirt hole under a cobbled_deepslate/stone cap with 0 pickaxes.
    // Dig 2 blocks sideways out of the soft wall to escape the cap, then exit upward instead of looping walkAway -> NO_PATH!
    const trySideBreakout = async () => {
      if (!enclosedNoPick()) return false
      const p0 = state.pos && { ...state.pos }
      log('взаперти под землёй без кирки — пробиваюсь 2 бл. вбок из-под каменной пробки')
      let sidestepped = false
      const lowHpCalm = (state.health ?? 20) <= 5 && (sit.foes ?? 0) === 0 && (state.tactics?.threatLevel ?? 0) < 1
      for (const dir of ['north', 'east', 'south', 'west']) {
        if (died) break
        // W128/s31: 2 шага × 2 блока камня по 7,5 с рукой, колотого глубинного сланца — по 17,5 с.
        // W175 (w174-l3 s4@81..126m): pass allowLowHp when calm at hp<=5 so side-breakout doesn't abort on block 0.
        const t = await act('tunnel', { direction: dir, length: 2, torchEvery: 0, hand: true, ...(lowHpCalm ? { allowLowHp: true } : {}), timeoutSeconds: 80 })
        if (died) break
        if (t && t.detail && ((t.detail.walked ?? 0) >= 1 || (t.detail.dug ?? 0) >= 2)) { sidestepped = true; break }
      }
      if (!died) {
        if (sidestepped) await act('shelter', { mode: 'exit' })
        else await act('unstuck', {})
        await refresh()
        await sense()
      }
      const p1 = state.pos
      const escaped = !!(sit.surface || (p0 && p1 && (p1.y - p0.y >= 2 || Math.hypot(p1.x - p0.x, p1.z - p0.z) >= 1.5)))
      if (escaped) {
        ;(loop as any).surfaceStallAt = null
        if (!died) loop.lastProgressAt = gameClock.now()
      }
      return escaped
    }
    const tryLowHpUpClimb = async (origin: { x: number; y: number; z: number } | null) => {
      if (!(dim() === 'overworld' && !sit.surface && !sit.night && !sit.inWater && !died &&
          (state.health ?? 20) <= 5 && (state.food ?? 20) < 18 &&
          (sit.foes ?? 0) === 0 && (state.tactics?.threatLevel ?? 0) < 1 &&
          typeof have === 'function' && typeof FOOD !== 'undefined' && typeof RAW !== 'undefined' &&
          !have(FOOD) && !have(RAW))) return false
      const towerBlocks = have(/^(cobblestone|cobbled_deepslate|netherrack|blackstone|dirt|stone|andesite|diorite|granite|tuff|basalt|sandstone|gravel)$|_planks$/)
      if (have(/_pickaxe$/) === 0 && typeof ensurePick === 'function' &&
          have(/_(?:log|stem)$/) * 4 + have(/_planks$/) >= (have('crafting_table') ? 3 : 7)) {
        await ensurePick()
        await refresh()
      }
      const hasPick = have(/_pickaxe$/) > 0
      if (!hasPick && towerBlocks < 4) return false
      log(`под землёй при хп ${Math.round(state.health ?? 0)} и 0 еды surface отказал — поднимаюсь закрытым столбом (tunnel up${hasPick ? '' : ' hand'}) к еде`)
      await act('tunnel', { direction: 'up', length: hasPick ? 24 : 16, timeoutSeconds: hasPick ? 90 : 180, allowLowHp: true, ...(hasPick ? {} : { hand: true }) })
      await refresh()
      await sense()
      if (sit.surface || (state.pos && origin && state.pos.y - origin.y >= 2)) {
        ;(loop as any).surfaceStallAt = null
        if (!died) loop.lastProgressAt = gameClock.now()
        return true
      }
      return false
    }
    const stall = (loop as any).surfaceStallAt
    const pos = state.pos
    const recentlyStalled = !!(stall && pos && (gameClock.now() - stall.t) < 60000 &&
      Math.hypot(pos.x - stall.x, pos.y - stall.y, pos.z - stall.z) < 4)
    if (recentlyStalled) {
      if (await trySideBreakout()) return
      if (await tryLowHpUpClimb(pos ? { ...pos } : null)) return
      if (!sit.surface && (state.health ?? 20) <= 5) {
        log(`подъём здесь не дал прогресса при критически малом хп (${Math.round(state.health ?? 0)}) под землёй — вглубь пещеры вбок не иду`)
        // W70 (w69-l3-fullrun slot-2@49m WATCHDOG:stone at hp=4, food=20): when hunger>=18 allows natural regen,
        // wait 15s (not 5s) so HP recovers >5 and surface ascent resumes cleanly!
        if (!died && (state.food ?? 0) >= 18 && (sit.foes ?? 0) === 0) {
          await act('wait', { seconds: 15 })
        } else if (!died && gameClock.now() - turnStart < 3000) {
          await act('wait', { seconds: 5 })
        }
        return
      }
      log('подъём здесь уже не дал прогресса — ухожу в сторону для нового обзора')
      await walkAway(walkDist, Math.PI / 3)
      return
    }
    const before = pos && { ...pos }
    const wasSurface = !!(typeof sit !== 'undefined' && sit?.surface)
    const ok = await toSurface()
    await refresh()
    await sense()
    const after = state.pos
    const hasPos = !!(before && after && Number.isFinite(before.x) && Number.isFinite(after.x))
    const dy = hasPos ? after.y - before.y : 0
    const moved = hasPos ? Math.hypot(after.x - before.x, after.z - before.z) : 0
    // W29 (w28-l3-fullrun slot-2): climbing >=12 blocks upward or emerging into open sky from a deep portal
    // is real progress — refresh watchdog so a healthy bot reaching y=65 is never killed on the very next turn.
    if (dim() === 'overworld' && !died && ((!wasSurface && sit.surface) || (hasPos && dy >= 12))) {
      loop.lastProgressAt = gameClock.now()
    }
    // W17: surface can report out:true ("и так наверху") with 0 movement while sit.surface stays false
    // (pit/canopy mismatch). Force a lateral walkAway so idle actually changes viewpoint instead of spinning!
    const noProgress = hasPos && (((!ok || !sit.surface) && dy <= 0 && moved < 2) || (dy < 2 && moved < 4))
    if (noProgress) {
      // W19 (w18-l2-ow slot-4) + W175 (w174-l3 s4@81..126m): под землёй днём при хп <= 5, сытости < 18 и 0 еды
      // surface отказывает «критически мало». Безопасный столб 1×1 вверх (tunnel up, с hand:true без кирки) выводит к еде.
      if (await tryLowHpUpClimb(before)) return
      if (await trySideBreakout()) return
      ;(loop as any).surfaceStallAt = { x: after.x, y: after.y, z: after.z, t: gameClock.now() }
      if (!sit.surface && (state.health ?? 20) <= 5) {
        log(`подъём не дал прогресса при критически малом хп (${Math.round(state.health ?? 0)}) под землёй — вглубь пещеры вбок не иду`)
        if (!died && gameClock.now() - turnStart < 3000) await act('wait', { seconds: 5 })
        return
      }
      log('подъём не дал прогресса (или точка обзора не сменилась) — ухожу в сторону для нового обзора')
      await walkAway(Math.min(64, Math.max(32, walkDist)), Math.PI / 3)
    } else if (sit.surface || (hasPos && dy >= 2)) {
      ;(loop as any).surfaceStallAt = null
    }
  }
  if (process.env.ND_NE_STAY === '1' && dim() === 'the_nether' && need.length && need.every(x => cooling(x))) {
    const blocked = fails.get(failureKey('nether'))
    if (blocked?.observed !== undefined) {
      if (!blocked.covered) {
        blocked.covered = true
        const b = safeBurrow('поиск крепости: укрытие перед новым наблюдением')
        if (b.allow) {
          await act('ne_burrow', { why: 'поиск крепости: укрытие перед новым наблюдением', ...(b.sealBlock ? { item: b.sealBlock, preferSoft: true } : {}) })
          await refresh()
        }
      }
      await act('observe', { radius: 40 })
      await act('wait', { seconds: 3 }) // observation polling; elapsed time does not reopen the search
      return 'continue'
    }
    log(`в Аду этапы на паузе (${need.map(x => x.name).join(', ')}) — жду в толще (ND_NE_STAY)`)
    const b = safeBurrow('жду конца паузы')
    if (b.allow) {
      await act('ne_burrow', { why: 'жду конца паузы', ...(b.sealBlock ? { item: b.sealBlock, preferSoft: true } : {}) })
      await refresh()
    }
    await act('wait', { seconds: 45 })
    return 'continue'
  }
  if (upNeed.length && need.every(x => !x.defer() && (cooling(x) || !x.ready()))) {
    log(`в Аду нечем (${need.map(x => x.name).join(', ')}) — домой за: ${upNeed.map(x => x.name).join(', ')}`)
    await returnFromNether()
    return 'continue'
  }
  const causePaused = process.env.ND_OW_PAUSE_CAUSE === '1' && dim() === 'overworld'
    ? [...fails.entries()].filter(([name, f]) => f.owPause && cooling({ name })) : []
  // W131/s2: после возврата за едой охота на паузе, а дневная смена обзора
  // недоступна. Под крышей можно сменить выход, проверяя риск каждой клетки.
  const hunt = causePaused.find(([name]) => /^(FindFood|Recovery_food|food)$/.test(name))?.[1]
  if (hunt && !died && sit.night && !sit.surface && sit.work?.roof && sit.work.floor &&
      !sit.foes && !sit.inWater && !sit.buried && (state.tactics?.threatLevel ?? 0) < 1 &&
      known.foodReturnSeconds && known.portal && state.pos && !have(FOOD) && !have(RAW)) {
    const length = 16 // смена обзора по overworldFailureState
    const p = known.portal, dx = state.pos.x - p.x, dz = state.pos.z - p.z
    const rise = Math.max(0, p.y - state.pos.y)
    const dirs = ['north', 'east', 'south', 'west']
    const tried = hunt.nightExits || 0
    if (Math.hypot(dx, dz) < length && (sit.pickLeft || 0) >= 2 * length + rise + 2 && tried < dirs.length) {
      const away = Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? 1 : 3) : (dz > 0 ? 2 : 0)
      const direction = dirs[(away + tried) % dirs.length]
      hunt.nightExits = tried + 1
      log(`возврат за едой: смена выхода под крышей на ${length} бл. (${direction})`)
      await act('tunnel', { direction, length, nightWork: true, torchEvery: have('torch') ? 8 : 0, timeoutSeconds: 60 })
      if (!died) { await refresh(); await sense() }
      return 'continue'
    }
  }
  if (causePaused.length && !died && !sit.night && !sit.dusk && (state.tactics?.threatLevel ?? 0) < 1) {
    // select already offered useful graph alternatives. Deferred food must not suppress this view change.
    // W174 (w173-l3 s2@5.3m: hp=1, 0 food, FindFood+MineIron paused -> walkAway(64) straight into Skeleton -> DIED):
    // at critical HP (<=4), never launch a 64-bl. open surface view-change march under foes or while regen is active!
    const critHpIdle = dim() === 'overworld' && (state.health ?? 20) <= 4
    if (critHpIdle && ((sit.foes ?? 0) > 0 || (state.food ?? 20) >= 18)) {
      log(`этапы закрыты при критическом хп (${Math.round(state.health ?? 0)}) — дальний марш не начинаю, жду/восстанавливаюсь`)
      await act('wait', { seconds: 10 })
      await refresh()
      await sense()
      return 'continue'
    }
    const probe = causePaused[0][1]
    if ((probe.views || 0) >= 6) {
      // Спидран не сдаётся (owC2-06, owC1-13: БЛОКЕР и выход кампании на 9-й и 22-й мин): полный круг обзоров без смены причины —
      // паузы сняты, этапы снова по цене графа; новый круг обзоров — после следующих пустых заходов.
      resetPauses('полный круг обзоров без смены причины — пробую этапы снова')
      return 'continue'
    }
    probe.views = (probe.views || 0) + 1
    log('этапы закрыты прежней причиной — иду к новому обзору, затем пересчитываю граф')
    const viewDist = critHpIdle ? 16 : 64
    const viewPos0 = state.pos ? { x: state.pos.x, y: state.pos.y, z: state.pos.z } : null
    if (!sit.surface) await trySurfaceOrWalk(viewDist)
    else await walkAway(viewDist, Math.PI / 3)
    // W192 (w191-l3 s2@60..90.3m Phantom on mountain peak (65,121,10), hp=1, food=0, 0 pickaxes):
    // walkAway passes descent:false, so on a steep peak all 6 radial goto calls return NO_PATH with 0 movement!
    // When surface walkAway moves <1.5 bl. with 0 foes, descend carefully with maxFallHp:0 (descent:true + bridge:true),
    // falling back to a 4-step hand stair descent (maxFallHp:0) off high peaks (y>=76) so FindFood/AcquireWood can proceed!
    const viewMoved = viewPos0 && state.pos
      ? Math.hypot(state.pos.x - viewPos0.x, state.pos.y - viewPos0.y, state.pos.z - viewPos0.z)
      : 1
    if (!died && sit.surface && viewPos0 && viewMoved < 1.5 && (sit.foes ?? 0) === 0 && (state.tactics?.threatLevel ?? 0) < 1) {
      const peakDirs: Array<[string, number, number]> = [['east', 16, 0], ['south', 0, 16], ['west', -16, 0], ['north', 0, -16]]
      const peakIdx = ((loop as any)._peakDir || 0) % peakDirs.length
      ;(loop as any)._peakDir = peakIdx + 1
      const [peakDir, pdx, pdz] = peakDirs[peakIdx]
      const tx = Math.round(viewPos0.x + pdx)
      const tz = Math.round(viewPos0.z + pdz)
      log(`смена обзора не сдвинула с места на поверхности (${Math.round(viewPos0.x)},${Math.round(viewPos0.y)},${Math.round(viewPos0.z)}) — пробую осторожный спуск (${peakDir}, maxFallHp:0)`)
      await act('goto', { x: tx, z: tz, range: 4, timeoutSeconds: 30, surface: false, descent: true, maxFallHp: 0, bridge: true })
      const afterDesc = viewPos0 && state.pos
        ? Math.hypot(state.pos.x - viewPos0.x, state.pos.y - viewPos0.y, state.pos.z - viewPos0.z)
        : 0
      if (!died && afterDesc < 1.5 && viewPos0.y >= 76) {
        log(`крутой пик (y=${Math.round(viewPos0.y)}): goto(descent:true) не сошёл — спускаюсь ступенями вниз (${peakDir}, maxFallHp:0)`)
        await act('dig_down', { mode: 'stairs', direction: peakDir, depth: 4, maxFallHp: 0, hand: true, timeoutSeconds: 45 })
      }
      const afterPeak = viewPos0 && state.pos
        ? Math.hypot(state.pos.x - viewPos0.x, state.pos.y - viewPos0.y, state.pos.z - viewPos0.z)
        : 0
      if (!died && afterPeak >= 2) {
        probe.views = 0
        loop.lastProgressAt = gameClock.now()
      }
    }
    await refresh()
    await sense()
    await readMemory()
    // No blanket reset: only an actually changed cause can reopen its stage.
    return 'continue'
  }
  const paused = need.filter(x => cooling(x) && !fails.get(failureKey(x.name))?.owPause).map(x => Math.ceil((fails.get(failureKey(x.name)).until - gameClock.now()) / 60000))
  // Under ND_OW_PAUSE_CAUSE=1, fails stores strategy IDs (e.g. MineIron, ScoutLava) rather than stage names (iron, cast);
  // treat active causePaused entries as blocked so dusk/night fallback doesn't misclassify them as unblocked and wait 60 s.
  const isCoolingOrCausePaused = (x: any) => cooling(x) || (causePaused.length > 0 && dim() === 'overworld')
  const blocked = need.every(x => !x.defer() && (isCoolingOrCausePaused(x) || !x.ready()))
  log(`${blocked ? 'нет доступного шага' : 'нужные этапы отложены'} (${need.map(x => `${x.name}${cooling(x) ? '·пауза' : ''}${x.ready() ? '' : '·нечем'}${x.defer() ? '·отложен' : ''}`).join(', ')}) — жду${paused.length ? `: ближайшая пауза кончится через ${Math.min(...paused)} мин` : ' изменения обстановки'}`)
  if (dim() === 'the_nether') {
    if (process.env.ND_NE_STAY === '1') {
      const b = safeBurrow('жду конца паузы')
      if (b.allow) { await act('ne_burrow', { why: 'жду конца паузы', ...(b.sealBlock ? { item: b.sealBlock, preferSoft: true } : {}) }); await refresh() }
    } else {
      const returned = await returnFromNether()
      // P2 (W150 r1/s3): возврат домой провалился (путь не прошёл — travel.ts «переход пешком не запускаю») — НЕ
      // ждать под угрозой: цикл «жду изменения обстановки» у открытого тела → смерть Piglin. Выжить: укрытие
      // (ne_burrow при мягком пломбе, иначе shelter box) + отхил; открытый ход без cover не повторяю — тело под
      // укрытием, а recovery-штрек к порталу пробует travel.ts (P2) на следующих заходах.
      if (!returned && !died && dim() === 'the_nether' && !inSealedBurrow()) {
        const n = ((loopIdle as any)._neReturnFails || 0) + 1
        ;(loopIdle as any)._neReturnFails = n
        const cover = shouldBurrowInNether({ why: 'возврат домой не удался — укрытие вместо ожидания', requireThreat: false })
        if (cover.allow) {
          log(`возврат домой не удался (${n}) — не жду открытым телом, закрываюсь штреком (ne_burrow)`)
          await act('ne_burrow', { why: 'возврат домой не удался — укрытие вместо ожидания', ...(cover.sealBlock ? { item: cover.sealBlock, preferSoft: true } : {}) })
        } else {
          log(`возврат домой не удался (${n}) — не жду открытым телом, укрытие (shelter box)`)
          await act('shelter', { mode: 'box' })
        }
        if (!died) await act('refuge', { minHp: 16, maxSeconds: 30, stayIn: true, why: 'возврат не удался — отхил в укрытии' })
        await refresh()
        // ждать уже под укрытием (не открытым телом): паузы/кулдауны истекают, а следующий заход пробует возврат
        // с дрейфом к порталу (travel.ts P2). Открытым телом не стоим — именно этого «жду изменения обстановки»
        // у открытого тела и боялись (смерть Piglin в W150).
      }
      if (returned) (loopIdle as any)._neReturnFails = 0
    }
  } else if ((sit.night || (NIGHT_DOWN2() && sit.dusk)) && sit.surface && dim() === 'overworld') await nightGuard({ dusk: true })
  // Верхний мир: граф молчит из-за угрозы (select: threatLevel ≥ 2), тело у тактики — короткое ожидание, а не 60 с: угроза
  // снята через секунды, и ожидание шло впустую (S8b s8b-a1-3: ×10+ «жду» по 60 с ночью, ~6 игр. мин без хода; S8c).
  const threatWait = dim() === 'overworld' && (state.tactics?.threatLevel ?? 0) >= 1 && process.env.ND_OW_THREAT_WAIT !== '0'
  // Все нужные этапы на паузе после пустых заходов — не стоять по 60 с (cl-a/cl-b/cl-c 14.10: 15–45 мин простоя до сторожа):
  // новое место — новый обзор (звери, вода, лава, руда, постройки). Ночью при малом хп — по-прежнему ждать.
  if (!causePaused.length && dim() === 'overworld' && blocked && !threatWait && !died && ((state.health ?? 20) >= 14 || !sit.night) && process.env.ND_IDLE_RELOCATE !== '0') {
    const from = state.pos && { ...state.pos }
    log('все нужные этапы на паузе — не стою: меняю место для нового обзора')
    if (!sit.surface) await trySurfaceOrWalk(64)
    else await walkAway(64, Math.PI / 3)
    await refresh()
    const moved = from && state.pos ? Math.hypot(state.pos.x - from.x, state.pos.y - from.y, state.pos.z - from.z) : 0
    if (moved >= 32) resetPauses('новое место')
    if (moved >= 8 || died) return 'continue'
  }
  // ND_OW_IDLE_ANSWER=1: этапы на паузе, а враг рядом — ответить (бой по цене, отход, коробка), а не стоять «wait 3»: owF1-02 21.10 —
  // зомби бил по 3 каждую секунду, пять «жду изменения обстановки» подряд, хп 16 → 0.
  if (process.env.ND_OW_IDLE_ANSWER === '1' && threatWait && (sit.foes ?? 0) > 0 && !died) { await answerThreat('mob_attack'); return 'continue' }
  if (gameClock.now() - turnStart < 20000) {
    if (dim() === 'overworld') await leaveWater()
    if (!sit.inWater && !died) {
      const w = await act('wait', { seconds: threatWait ? 3 : causePaused.length ? 10 : 60 })
      // W21 (w20-l2-ow slot-2): если wait прерван TACTICAL при 0 видимых врагах — проверить завал (suffocation) и откопаться!
      if (dim() === 'overworld' && !died && (w?.status === 'interrupted' || w?.code === 'TACTICAL') && (sit.foes ?? 0) === 0) {
        await sense()
        if ((sit.buried || (sit.work?.walls === 4 && sit.work?.roof === true)) && !died && typeof waitDugOut === 'function') {
          log('wait прерван тактикой без врагов (удушье/завал) — освобождаюсь (waitDugOut)')
          await waitDugOut()
        }
      }
    }
  }
  return 'continue'
}

export { loopIdle }

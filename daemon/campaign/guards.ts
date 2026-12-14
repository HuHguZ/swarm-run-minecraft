'use strict'
// Отдых и ночь: rest, укрытие до утра, ночная стража, возврат после смерти, склад у базы.
import { NIGHT_DOWN, NIGHT_DOWN2 } from './flags'
import { call, sleep } from './rpc'
import { state, sit, restIdleUntil, died, lostBag, lostAt, resting, fighting, known, routeHealing, blazeDugInAt,
  blazeDugInPos, setDetached, setDied, setFighting, setRestIdleUntil, setResting } from './state'
import { log } from './log'
import { have, y, dim, RAW, FOOD, planksFor, portalFar, hungerOnlyCook } from './queries'
import { sense, refresh, readMemory } from './observe'
import { canWorkAtNight } from './stages/table'
import { act } from './act'
import { afterRefuge, refugeRun, waitDugOut, markSealedBurrow, inSealedBurrow, parseDryLedge, markFallingCeiling, nearFallingCeiling, markDryEscapeFire, recentDryEscapeFire } from './danger'
import { homeLeash, walkAway, goToward, returnFromNether } from './travel'
import { craft, ensurePick } from './kit'
import { makeBed, cook, quickHunt } from './food'
import * as gameClock from '../src/game-clock'
// W142 P2: флаг повторного входа подъёма из rest — toSurface→act→rest не должен звать вложенный подъём.
let restEscapeClimb = false
async function rest (minHp = 16) {
  setResting(true)
  try {
    await sense()
    if (sit.buried) await waitDugOut()
    if (sit.inLava) {
      log('я в лаве — сначала выход из лавы, а не нора/уборка/ход')
      const was = fighting
      setFighting(true)
      try {
        await act('escape_fire')
        await sense()
        if (sit.inLava && !died) await act('wait', { seconds: 1 })
        await sense()
      } finally { setFighting(was) }
      return
    }
    // W180 (w179-l3 s4@138.8m, #887) + W192 + W194 (w193-l25 s3@32.6m & w193-l3 s1@103.2m: state._lastDryEscapeFireAt
    // was wiped by setState() inside act('escape_fire'), so rest() immediately ran a 2nd escape_fire on dry ground!):
    // check persistent module-level recentDryEscapeFire(12000) (plus state fallback for raw-VM) so !inLava NEVER repeats escape_fire!
    const fireproof = !!(state.fireResistance || (state.tactics && state.tactics.state && state.tactics.state.fireResistance))
    const nowFireMs = typeof gameClock !== 'undefined' && typeof gameClock.now === 'function' ? gameClock.now() : Date.now()
    const recentDryFireEsc = !sit.inLava && (
      (typeof recentDryEscapeFire === 'function' && recentDryEscapeFire(12000)) ||
      (!!(state && state._lastDryEscapeFireAt) && (nowFireMs - state._lastDryEscapeFireAt) < 12000)
    )
    if (dim() === 'the_nether' && (sit.onFire || state.onFire) && !fireproof && !died && !recentDryFireEsc) {
      log(`в Аду горю без огнестойкости (хп ${Math.round(state.health ?? 0)}) — сначала escape_fire, не ne_burrow/refuge в огне`)
      if (!sit.inLava) {
        if (state) state._lastDryEscapeFireAt = nowFireMs
        if (typeof markDryEscapeFire === 'function') markDryEscapeFire()
      }
      const was = fighting
      setFighting(true)
      try {
        await act('escape_fire')
        await sense()
      } finally { setFighting(was) }
      if (died) return
    } else if (dim() === 'the_nether' && (sit.onFire || state.onFire) && !fireproof && !died && recentDryFireEsc) {
      log(`в Аду сухой огонь после недавнего escape_fire (хп ${Math.round(state.health ?? 0)}) — не повторяю escape_fire впустую, иду сразу в укрытие`)
    }
    if (sit.inWater) {
      const was = fighting
      const undergroundWater = dim() === 'overworld' && y() < 55
      setFighting(true)
      let surfRes = null
      try { surfRes = await act('surface', { targetY: y() + (undergroundWater ? 6 : 2), timeoutSeconds: 30, preferPillar: undergroundWater }) } finally { setFighting(was) }
      await sense()
      // W172 (w171-l3 s1@62..64m: stuck in surface water beside a 3-5 bl. steep bank; surface(preferPillar:false)
      // reported dry bank (-28,65,-102) in note, then blind walkAway(12) swam back into deep ocean -> drowned):
      // first walk directly to the dry bank from note, or pillar out if carrying blocks!
      if (!undergroundWater && sit.inWater && !died) {
        const dryBank = typeof parseDryLedge === 'function' ? parseDryLedge(surfRes) : null
        if (dryBank) {
          setFighting(true)
          try { await act('goto', { x: dryBank.x, y: dryBank.y, z: dryBank.z, range: 1, surface: false, timeoutSeconds: 20 }) } finally { setFighting(was) }
          await sense()
        }
        if (sit.inWater && !died && have(/^(cobblestone|cobbled_deepslate|dirt|netherrack|sandstone)$/) >= 4) {
          setFighting(true)
          try { await act('surface', { targetY: y() + 4, timeoutSeconds: 20, preferPillar: true }) } finally { setFighting(was) }
          await sense()
        }
      }
      if (undergroundWater && sit.inWater && !died) {
        setFighting(true)
        try { await act('tunnel', { direction: 'up', length: 3, timeoutSeconds: 20 }) } finally { setFighting(was) }
        await sense()
      }
      for (let k = 0; k < 2 && sit.inWater && !died && state.pos && !undergroundWater; k++) {
        setFighting(true)
        try { await walkAway(12, k ? 1.2 : 0) } finally { setFighting(was) }
        await sense()
      }
      if (died) return
      if (sit.inWater) {
        if ((have(FOOD) || have(RAW)) && (state.food ?? 20) < 20) await act('eat')
        await shelterFailed('WATER', 'не вышел из воды — лечение ожиданием небезопасно')
        return
      }
    }
    const hpDisp = (h => h > 0 && h < 1 ? 1 : Math.round(h))(state.health ?? 0)
    log(`мало хп (${hpDisp}) — прячусь и отлёживаюсь`)
    // Навык blaze оставил тело в своей яме под ифритами — укрытие уже есть: refuge выводил из ямы под шары (S1d s1d-N-3: хп 8 → 3 → 0
    // за секунду, «CORNERED»). Лечиться в яме: еда и ожидание.
    const inBlazePit = dim() === 'the_nether' && gameClock.now() - blazeDugInAt < 180000 && !!blazeDugInPos && !!state.pos &&
      Math.hypot(blazeDugInPos.x - state.pos.x, blazeDugInPos.z - state.pos.z) < 1.5 && Math.abs(blazeDugInPos.y - state.pos.y) < 1.5
    if (inBlazePit) {
      log('в яме навыка blaze — лечусь в ней, не выхожу')
      if ((have(FOOD) || have(RAW)) && (state.food ?? 20) < 20) await act('eat')
      await act('wait', { seconds: 20 })
      return
    }
    let refugeNoFood = false
    let refugeFailed = false
    if (sit.foes > 0) {
      // W159 (w158-l3-fullrun s2@+17.6m: fall hp 20->5 underground near Skeleton -> rest() called refugeRun without
      // digging a 2-deep pit first -> refuge chose open-cave flee «бегство» hp 5->0 in 6.5s):
      // at hp <= 8 under a ranged foe without shield in Overworld with a pickaxe, dig a sealed 2-deep pit FIRST!
      const shieldHere = have('shield') > 0 || /shield/.test(JSON.stringify(state.offHand || ''))
      const firstFoe = (sit.fight && sit.fight.first) || sit.first || {}
      const order = (sit.fight && Array.isArray(sit.fight.order)) ? sit.fight.order : []
      const rangedFoe = (firstFoe.ranged && firstFoe.name !== 'witch') ? firstFoe : order.find(o => o && o.ranged && o.name !== 'witch')
      const hasDigPick = have(/_pickaxe$/) > 0 && (sit.pickLeft == null || sit.pickLeft >= 4)
      // W184 (w183-l3 s3@43.6m: hp=5 with Zombie in melee + Skeleton -> shelter(enter,2) stood still digging
      // cobblestone -> DIED mid-dig, or with 0 pickaxes failed "cobblestone голыми руками не ломается"):
      // when a melee mob is within <=5 bl. OR we have 0 pickaxes at hp<=8 under a ranged foe, NEVER stand still
      // digging a 2-deep stone pit — try fast shelter(box) (if blocks>=6) or flee(15)!
      const closeMeleeFoe = (firstFoe && !firstFoe.ranged && (firstFoe.dist ?? 99) <= 5) ||
        order.some(o => o && !o.ranged && (o.dist ?? 99) <= 5)
      // W196 (w195-l25/s1@60.2m Zombified Piglin inside cell): when a melee mob is physically inside our cell
      // (dist <= 1.9), shelter(box) cannot place blocks ("в клетке стоит ...") — skip box and flee immediately!
      const mobInCellHere = (firstFoe && !firstFoe.ranged && Number.isFinite(firstFoe.dist) && firstFoe.dist <= 1.9) ||
        order.some(o => o && !o.ranged && Number.isFinite(o.dist) && o.dist <= 1.9)
      const boxBlocksHere = have(/^(cobblestone|cobbled_deepslate|dirt|netherrack|blackstone|stone|andesite|diorite|granite|tuff|sandstone|basalt|polished_basalt|nether_bricks|polished_blackstone_bricks|cracked_polished_blackstone_bricks)$|_planks$/)
      const noPickUndergroundCrowd = !sit.surface && !hasDigPick && boxBlocksHere >= 6 && (sit.foes ?? 0) >= 2 && (state.health ?? 20) <= 10
      let pitSealed = false
      if ((((state.health ?? 20) <= 8 && rangedFoe && !shieldHere) || noPickUndergroundCrowd) && !sit.inWater && dim() === 'overworld' && !died) {
        // W206 (w205-l3/s3,s4 cave Skeleton y=17..22): underground with >=6 blocks & clear cell, seal instant shelter(box) BEFORE slow shelter(enter)!
        if (!sit.surface && rangedFoe && !shieldHere && boxBlocksHere >= 6 && !mobInCellHere) {
          log(`мало хп (${Math.round(state.health ?? 0)}) в пещере при стрелке (${rangedFoe.name}) — мгновенная коробка (box) до норы`)
          const bxCave = await act('shelter', { mode: 'box' })
          if (!died && (typeof closedShelter === 'function' ? closedShelter(bxCave) : !!(bxCave && bxCave.detail && bxCave.detail.sealed))) {
            if (typeof markSealedBurrow === 'function') markSealedBurrow()
            pitSealed = true
          }
        }
        if (!pitSealed && !died && hasDigPick && !closeMeleeFoe && rangedFoe && !shieldHere) {
          log(`мало хп (${Math.round(state.health ?? 0)}) при стрелке (${rangedFoe.name}) без щита — сначала закрытая нора под ноги`)
          const sh = await act('shelter', { mode: 'enter', depth: 2 })
          if (!died && (typeof closedShelter === 'function' ? closedShelter(sh) : !!(sh && sh.detail && sh.detail.sealed))) {
            if (typeof markSealedBurrow === 'function') markSealedBurrow()
            pitSealed = true
          }
        } else if (!pitSealed && !died) {
          if (boxBlocksHere >= 6 && !mobInCellHere) {
            log(`мало хп (${Math.round(state.health ?? 0)}) при ${closeMeleeFoe ? 'враге в упор' : 'отсутствии кирки'} — быстрая коробка (box), не открытое бегство/яма`)
            const bx = await act('shelter', { mode: 'box' })
            if (!died && (typeof closedShelter === 'function' ? closedShelter(bx) : !!(bx && bx.detail && bx.detail.sealed))) {
              if (typeof markSealedBurrow === 'function') markSealedBurrow()
              pitSealed = true
            }
          }
          if (!pitSealed && !died) {
            log(`мало хп (${Math.round(state.health ?? 0)}) — ${mobInCellHere ? 'моб в клетке' : 'коробка/нора не вышли'}, рву дистанцию (flee)`)
            await act('flee', { timeoutSeconds: 15 })
            await sense()
            pitSealed = true
          }
        }
      }
      if (dim() === 'the_nether' && !sit.inLava && (state.health ?? 20) <= 11 && !died) {
        // W178 (#869) + W189 + W200 (w199-l3/s4@80.7m blaze_rod x3, hp=8, foes=3 Blazes -> ne_burrow dropped 8->2 -> DIED):
        // under >=2 ranged fire foes (blaze|ghast) at hp<=11 with >=6 blocks, seal instant 0.4s shelter(box) BEFORE slow ne_burrow!
        // Preserves W189-4 (hp=9, foes=1 -> ne_burrow) and W180-4 (hp=10, non-ranged -> flee/ne_burrow).
        const hasCoverTools = have(/_pickaxe$/) > 0 || have(/^(cobblestone|cobbled_deepslate|netherrack|blackstone|dirt|stone|basalt|nether_bricks)$|_planks$/) >= 4
        const stillOnFire = (sit.onFire || state.onFire) && !(state.fireResistance || (state.tactics && state.tactics.state && state.tactics.state.fireResistance))
        const rangedFireFoe = /^(blaze|ghast)$/.test(String(firstFoe.name || '')) ||
          order.some(o => o && /^(blaze|ghast)$/.test(String(o.name || '')))
        const unclosableParapet = (sit.work && sit.work.floor === false) || (sit.surface === true && (sit.foes ?? 0) >= 5)
        let boxBlockedCell = mobInCellHere || unclosableParapet
        if (!boxBlockedCell && (state.health ?? 20) <= 11 && (sit.foes ?? 0) >= 2 && rangedFireFoe && boxBlocksHere >= 6) {
          log(`в Аду мало хп (${Math.round(state.health ?? 0)}) под огнём (${sit.foes} врагов) — мгновенная коробка (box), не долгий ne_burrow`)
          const bxNe = await act('shelter', { mode: 'box' })
          await sense()
          if (!died && (typeof closedShelter === 'function' ? closedShelter(bxNe) : !!(bxNe && bxNe.detail && bxNe.detail.sealed))) {
            if (typeof markSealedBurrow === 'function') markSealedBurrow()
            pitSealed = true
          } else {
            const bxNeStopped = String(bxNe && bxNe.detail && bxNe.detail.stopped || '')
            if (/в клетке стоит|клетка не закрывается/.test(bxNeStopped)) {
              boxBlockedCell = true
              // W202 (w201-l25/s3@21.1m: fortress stairs/fence y=77 under 4 Blazes -> shelter(box) "клетка не закрывается"):
              // step 3 bl. onto a flat tile (descent:false, maxFallHp:0) and retry shelter(box) ONCE before falling back to flee!
              if (!died && /клетка не закрывается/.test(bxNeStopped) && !/в клетке стоит/.test(bxNeStopped) && state.pos) {
                rest['_unclosableNeCell'] = { x: state.pos.x, y: state.pos.y, z: state.pos.z, at: typeof gameClock !== 'undefined' && typeof gameClock.now === 'function' ? gameClock.now() : 0 }
                const rRot = ((rest['_unclNeRot'] || 0) + 1) % 4
                rest['_unclNeRot'] = rRot
                const rDirs = [[3, 0], [0, 3], [-3, 0], [0, -3]]
                const [rdx, rdz] = rDirs[rRot]
                log('в Аду коробка на ступеньке/ограде не закрылась — шаг на 3 бл. (maxFallHp:0) и повтор shelter(box)')
                await act('goto', { x: Math.round(state.pos.x + rdx), y: Math.round(state.pos.y), z: Math.round(state.pos.z + rdz), range: 1, descent: false, maxFallHp: 0, timeoutSeconds: 6 })
                await sense()
                if (!died) {
                  const bxNe2 = await act('shelter', { mode: 'box' })
                  await sense()
                  if (!died && (typeof closedShelter === 'function' ? closedShelter(bxNe2) : !!(bxNe2 && bxNe2.detail && bxNe2.detail.sealed))) {
                    if (typeof markSealedBurrow === 'function') markSealedBurrow()
                    pitSealed = true
                  }
                }
              }
            }
          }
        }
        const noPickMeleeCrowd = have(/_pickaxe$/) === 0 && !rangedFireFoe && (sit.foes ?? 0) >= 3
        if (!pitSealed && !died && !boxBlockedCell && !noPickMeleeCrowd && hasCoverTools && (!stillOnFire || rangedFireFoe)) {
          log(`в Аду мало хп (${Math.round(state.health ?? 0)}) при врагах (${sit.foes}) — закрываюсь в толще (ne_burrow), не открытый refuge`)
          const bw = await act('ne_burrow', { why: 'в Аду мало хп при врагах' })
          await sense()
          if (bw && bw.detail && (bw.detail.ok || bw.detail.sealed === true || /уже в своём штреке/.test(bw.detail.why || ''))) pitSealed = true
        }
        if (!pitSealed && !died) {
          const fleePos1 = state.pos ? { x: state.pos.x, y: state.pos.y, z: state.pos.z } : null
          log(`в Аду мало хп (${Math.round(state.health ?? 0)}) при врагах (${sit.foes}) — ${mobInCellHere ? 'моб в клетке, ' : unclosableParapet ? 'открытый уступ под шквалом, ' : ''}рву дистанцию (flee), не открытый refuge`)
          await act('flee', { timeoutSeconds: 8, safeDist: 16 })
          await sense()
          // W206 (w205-l3/s1@53.9m hp=1 in fire: 3x flee with 0 movement -> DIED):
          // if flee made 0 movement while still critical hp<=6, record zeroFleeNe so subsequent cover
          // branches in this same rest() or next turn NEVER repeat flee 2x/3x on the same cell!
          const fleeMoved1 = fleePos1 && state.pos ? Math.hypot(state.pos.x - fleePos1.x, state.pos.z - fleePos1.z) : 0
          if (!died && fleeMoved1 < 1 && (state.health ?? 20) <= 6 && state.pos) {
            rest['_zeroFleeNe'] = { x: state.pos.x, y: state.pos.y, z: state.pos.z, at: typeof gameClock !== 'undefined' && typeof gameClock.now === 'function' ? gameClock.now() : 0 }
          }
          pitSealed = true
        }
      }
      if (!pitSealed && !died) {
        const canHealInside = (have(FOOD) || have(RAW) || (state.food ?? 20) >= 18)
        const preferStay = (state.health ?? 20) <= 8 && !sit.surface && dim() === 'overworld' && canHealInside && !!rangedFoe && !shieldHere
        const rf = await refugeRun(`мало хп (${Math.round(state.health ?? 0)}), врагов ${sit.foes}`, preferStay ? { stayIn: true } : {})
        const rfCode = rf && (rf.code || rf.detail?.code)
        if (rfCode === 'NO_FOOD') refugeNoFood = true
        if (rf && (rf.status === 'interrupted' || rfCode === 'CORNERED' || rfCode === 'NO_BLOCKS' || rfCode === 'TACTICAL')) refugeFailed = true
      }
    }
    if (died || (state.health ?? 0) >= minHp) return
    await sense()
    if (dim() === 'overworld' && !have(FOOD) && !have(RAW) && (state.food ?? 20) < 18 &&
        (!sit.night || state.playPolicy?.mode === 'speedrun')) {
      if (sit.night && (state.health ?? 20) <= 4) {
        // refugeRun above already handled any visible attacker. Without food, waiting cannot heal.
        setRestIdleUntil(gameClock.now() + 60000)
        return
      }
      // W177 (w176-l3 s3@4.4m: after refuge:CORNERED on open ground at hp=5 with 4 foes, dawn-wait logged
      // "сижу, пока не сгорят" and re-ran refugeRun in open air -> killed by Skeleton):
      // NEVER wait for dawn outside a confirmed sealed shelter (!sit.work?.sealed) or right after refuge failed!
      // W181 (w180-l3 s3@68.8m): inSealedBurrow is a function, not a boolean — call it so open caves aren't treated as sealed!
      const sealedShelterNow = !!(sit.work && sit.work.sealed === true) || (typeof inSealedBurrow === 'function' ? !!inSealedBurrow() : (typeof inSealedBurrow !== 'undefined' && !!inSealedBurrow))
      if (!sit.night && process.env.ND_REFUGE_SIT !== '0' && sit.foes > 0 && (state.health ?? 20) < 10 && !died) {
        if (sealedShelterNow && !refugeFailed) {
          log(`еды нет, рассвет, хп ${Math.round(state.health ?? 0)}, врагов рядом ${sit.foes} — сижу, пока не сгорят или уйдут`)
          await refugeRun(`рассвет, хп мало, врагов ${sit.foes}`, { minHp: 20, maxSeconds: 120 })
          if (died) return
          await sense()
        } else {
          log(`еды нет, рассвет, хп ${Math.round(state.health ?? 0)}, врагов ${sit.foes}, но укрытие не закрыто — на открытом не сижу, рву дистанцию`)
          await act('flee', { timeoutSeconds: 15 })
          if (died) return
          await sense()
        }
      }
      // W140 (6/8 NO_FOOD смертей: refugeRun→NO_FOOD→tunnelAway→смерть): ветка «еды нет — лечит только охота»
      // просто ставила idle (+60 с) без охоты — бот голодал и не лечился. Запустить настоящую охоту/есть поверху
      // днём (quickHunt — животные), затем eat до сытости ≥18 (реген 1.21.11 требует food ≥18). Подъём к
      // поверхности здесь НЕ запускаю: rest вызывается из act внутри подъёма (toSurface→act→rest), повторный
      // toSurface из rest = рекурсия и порча состояния. Ночь/враги/вода/хп<10 или уже вылечены — охота не
      // нужна/опасна, оставить короткое ожидание как последний резерв.
      const huntSafe = () => !sit.night && sit.surface && !sit.inWater && (sit.foes ?? 0) === 0 &&
        (state.health ?? 20) >= 10 && (state.health ?? 0) < minHp && !died
      if (huntSafe()) {
        log('еды нет — иду на настоящую охоту (поверху, день, врагов нет), затем eat до сытости ≥18 (реген)')
        await quickHunt()
        await sense()
        if ((have(FOOD) || have(RAW)) && (state.food ?? 20) < 20) await act('eat')
        await sense()
        if (!died && (state.health ?? 0) >= minHp) return
      }
      // W142 P2: под землёй «еды нет» — простой (+60 с) не лечит (реген 1.21.11 требует сытость ≥18, а еды
      // нет) и заглубляет голодную ловушку (slot-4 W141: хп 16→1 в воде под землёй; slot-4f2: «еды нет, день —
      // лечит только охота, иду» + goto NO_PATH под землёй). Вместо простоя — путь: вылезть наверх и там
      // охотиться/есть. Подъём ЧЕРЕЗ act (tunnel-up + surface/pillar — тот же способ, что выход из воды в
      // rest), а НЕ toSurface: rest зовётся из act внутри подъёма (toSurface→act→rest), и вложенный toSurface
      // ломает состояние (snow-тест, w140); флага «подъём идёт» из underground нет. Ограниченный подъём при
      // хп<10 и врагов нет; иначе — короткое ожидание как последний резерв.
      // W158: strictly guard underground restEscapeClimb with !sit.night so low-HP bots never climb onto
      // the night surface under skeletons/zombies!
      // W174 (w173-l3 s3@19.4m: hp=3, 0 pickaxes in cave (189,40,-76) with Zombie -> bare-hand tunnel -> DIED on tick 0):
      // check tactical threatLevel before starting underground restEscapeClimb (and require threatLevel===0 for bare-hand hp<=4)!
      const hpNow = state.health ?? 20
      const tacThreat = state.tactics?.threatLevel ?? 0
      const bareHandUnsafe = have(/_pickaxe$/) === 0 && hpNow <= 4 && tacThreat >= 1
      if (dim() === 'overworld' && !sit.night && !sit.surface && !sit.inWater && !died && hpNow < 10 &&
          (sit.foes ?? 0) === 0 && tacThreat < 2 && !bareHandUnsafe && !restEscapeClimb) {
        log(`под землёй, еды нет, хп ${Math.round(hpNow)} — простой не лечит (реген требует сытость ≥18, еды нет); лезу наверх через act, а не жду`)
        restEscapeClimb = true
        try {
          // W153 (P3, W152 r2/s1+r3/s4: «лезу наверх через act» при нет-кирка+нет-дерева падает в
          // каменной колонне — ловушка; голыми руками ломаются только мягкие блоки (dirt/gravel/sand),
          // stone/deepslate требует кирку — missingHarvestTool отказывает подъём). Без кирки сначала
          // боковой hand-штрек 2 бл. через мягкий wall (сменить колонну на подъёмную), затем столб
          // вверх (digUp вскрывает мягкий потолок рукой). Врагов нет (гейт выше) — ход безопасен.
          // W185 (w184-l3 s4@44.4m suffocated in a wall): after surface() stops on a falling gravel/sand
          // column ("колонка gravel ... сыплется в забой"), require >= 3 bl. horizontal sidestep (tunnel 4
          // + goto(surface:false) 6 bl. sideways) and NEVER call tunnel(up)/pillar in the same column!
          const fallingAbove = typeof nearFallingCeiling === 'function' && nearFallingCeiling()
          let mobBehindWall = false
          if (fallingAbove || (have(/_pickaxe$/) === 0 && !sit.surface)) {
            const startX = state.pos ? state.pos.x : 0
            const startZ = state.pos ? state.pos.z : 0
            const sideLen = fallingAbove ? 4 : 2
            const bareHand = have(/_pickaxe$/) === 0
            for (const dir of ['north', 'east', 'south', 'west']) {
              if (died || sit.surface) break
              const t = await act('tunnel', { direction: dir, length: sideLen, torchEvery: 0, ...(bareHand ? { hand: true } : {}), ...(hpNow <= 5 && (sit.foes ?? 0) === 0 ? { allowLowHp: true } : {}), timeoutSeconds: 25 })
              await sense()
              if (sit.surface) break
              // W186 (w185-l3 s4@99.1m Skeleton+Creeper at dawn in sealed pocket (170,64,-168)): if sideways tunnel
              // hits a mob behind the rock wall or TACTICAL, abort restEscapeClimb immediately instead of opening
              // another wall of the sealed pocket straight into the waiting mobs!
              const tStop = String((t && t.detail && t.detail.stopped) || '')
              if ((t && (t.status === 'interrupted' || t.code === 'TACTICAL')) ||
                  /порода между нами есть|рядом враг|skeleton|creeper|zombie|spider|witch/i.test(tStop)) {
                mobBehindWall = true
                log(`боковой выход упёрся в врага за стеной (${tStop.slice(0, 60) || 'TACTICAL'}) — остаюсь за стеной, другие стенки не вскрываю`)
                break
              }
              const movedHoriz = state.pos ? Math.hypot(state.pos.x - startX, state.pos.z - startZ) : 0
              if (fallingAbove) {
                if (movedHoriz >= 3 && !(typeof nearFallingCeiling === 'function' && nearFallingCeiling())) break
              } else if (t && t.detail && ((t.detail.walked ?? 0) >= 1 || (t.detail.dug ?? 0) >= 2)) {
                break
              }
            }
            if (!mobBehindWall && !died && !sit.surface && state.pos && typeof nearFallingCeiling === 'function' && nearFallingCeiling()) {
              for (const [gx, gz] of [[6, 0], [0, 6], [-6, 0], [0, -6]]) {
                if (died || sit.surface) break
                await act('goto', { x: Math.round(state.pos.x + gx), y: Math.round(state.pos.y), z: Math.round(state.pos.z + gz), range: 2, surface: false, timeoutSeconds: 20 })
                await sense()
                if (!(typeof nearFallingCeiling === 'function' && nearFallingCeiling())) break
              }
            }
          }
          const stillUnderFalling = typeof nearFallingCeiling === 'function' && nearFallingCeiling()
          if (mobBehindWall && !sit.surface && !died) {
            setRestIdleUntil(gameClock.now() + 15000)
          } else if (stillUnderFalling && !sit.surface && !died) {
            log('под колонкой gravel/sand и не удалось уйти вбок ≥ 3 бл. — не лезу tunnel(up)/pillar в той же колонке')
            setRestIdleUntil(gameClock.now() + 15000)
          } else {
            // Стлэс вверх (tunnel up, allowLowHp) + surface/pillar — ограниченный подъём к деревьям/животным.
            // W173 (w172-l3 s2@39..55m: hp=2, 0 food, 0 blocks at y=-27 -> tunnel(up,10) reached y=-17 cleanly, then
            // surface() refused "здоровья 2 — критически мало" -> trapped underground 16m until knocked into chasm):
            // when hp<=4 with a pickaxe during calm daytime underground, keep stair-climbing via tunnel(up, allowLowHp:true)
            // (which also harvests cobblestone blocks!) up to 3 legs toward y=60 instead of aborting on surface's hp<=4 gate!
            const towerBlocks = have(/^(cobblestone|cobbled_deepslate|netherrack|blackstone|dirt|stone|andesite|diorite|granite|tuff|basalt|sandstone|gravel)$|_planks$/)
            let upFalling = false
            const noteUpFalling = (res) => {
              const s = String((res && res.detail && res.detail.stopped) || (res && res.error) || '')
              if (/сверху сыплется блок|колонка gravel|sand/i.test(s)) {
                upFalling = true
                if (typeof markFallingCeiling === 'function' && state.pos) markFallingCeiling(state.pos)
              }
            }
            if (hpNow <= 4 && have(/_pickaxe$/) > 0) {
              for (let leg = 0; leg < 3 && !sit.surface && !died && !sit.night && (sit.foes ?? 0) === 0 && y() < 60 && have(/_pickaxe$/) > 0; leg++) {
                const yBefore = y()
                const upRes = await act('tunnel', { direction: 'up', length: 24, allowLowHp: true, timeoutSeconds: 120 })
                noteUpFalling(upRes)
                await sense()
                if (upFalling || y() - yBefore < 2) break
              }
            } else if (hpNow <= 4 && have(/_pickaxe$/) === 0 && tacThreat === 0 && towerBlocks >= 4) {
              // W175 (w174-l3 s4@81..126m WATCHDOG:food at y=7 with hp=1, 0 pickaxes, 1 plank, 800+ blocks):
              // calm daytime underground with 0 pickaxes and tower blocks -> break overhead stone by hand and pillar out
              // instead of aborting on stone and spinning wait(5s) for 45 min into WATCHDOG!
              for (let leg = 0; leg < 2 && !sit.surface && !died && !sit.night && (sit.foes ?? 0) === 0 && y() < 60 && have(/_pickaxe$/) === 0; leg++) {
                const yBefore = y()
                const upRes = await act('tunnel', { direction: 'up', length: 16, allowLowHp: true, hand: true, timeoutSeconds: 180 })
                noteUpFalling(upRes)
                await sense()
                if (upFalling || (upRes && /рядом враг|прерываю столб/i.test(String(upRes.detail && upRes.detail.stopped || '')))) break
                if (y() - yBefore < 2) break
              }
            } else {
              const handUp = have(/_pickaxe$/) === 0 && tacThreat === 0 && towerBlocks >= 4
              const upRes = await act('tunnel', { direction: 'up', length: 10, allowLowHp: true, ...(handUp ? { hand: true, timeoutSeconds: 180 } : { timeoutSeconds: 90 }) })
              noteUpFalling(upRes)
              await sense()
            }
            if (!sit.surface && !died && !upFalling) await act('surface', { targetY: Math.max(y() + 8, 63), timeoutSeconds: 60, preferPillar: true })
            await sense()
          }
          if (!died && sit.surface && !sit.night && (sit.foes ?? 0) === 0 && (state.health ?? 20) >= 10) {
            await quickHunt()
            await sense()
            if ((have(FOOD) || have(RAW)) && (state.food ?? 20) < 20) await act('eat')
          }
        } finally { restEscapeClimb = false }
        if (!died && (state.health ?? 0) >= minHp) return
        log(`еды нет, хп ${Math.round(state.health ?? 0)} — вылезть не удалось, короткое ожидание (подъём уже пробовали)`)
        setRestIdleUntil(gameClock.now() + 60000)
        return
      }
      // Охота недоступна/не удалась (ночь, враги, вода, хп<10 с врагами, уже вылечены, под землёй) —
      // короткое ожидание как резерв. Подъём к поверхности здесь НЕ запускаю (toSurface из rest = рекурсия,
      // snow-тест): act-подъём сделан выше только при хп<10 и врагов нет.
      log(`еды нет, ${sit.night ? 'ночь спидрана' : 'день'} — лечит только охота, иду`)
      setRestIdleUntil(gameClock.now() + 60000)
      return
    }
    // W175 (w174-l3 s2@125.5m: hp=1, food=17 after killing pig for porkchop -> rest() stalled trying to cook
    // before eating -> killed by Phantom): at critical 1-shot HP (<=4) below regen threshold (food<18) with no
    // cooked food, skip open cooking and eat safe raw food immediately so natural regen activates right away!
    const safeRawFood = have(/^(beef|porkchop|mutton|rabbit|cod|salmon|carrot|potato|melon_slice|sweet_berries|glow_berries|apple|bread|dried_kelp)$/) > 0
    const urgentRawEat = dim() === 'overworld' && (state.health ?? 20) <= 4 && (state.food ?? 20) < 18 && !have(FOOD) && safeRawFood
    if (have(RAW) && !urgentRawEat && !sit.foes && !sit.onFire && !sit.inLava && ((state.tactics?.threatLevel ?? 0) < 1 || hungerOnlyCook()) &&
        !(dim() === 'the_nether' && (have(FOOD) >= 4 || (state.health ?? 20) < 12)) &&
        !(routeHealing && process.env.ND_ROUTE_ENTERHEAL !== '0')) await cook()
    // W169 (w168-l3-fullrun s4@31.8m: hp=4, food=18 on night surface under Skeleton -> open eat {} -> DIED)
    // + W170 (w169-l3-fullrun s4@24.6m: hp=6, food=6 after refuge NO_FOOD with only raw chicken -> open eat {} -> DIED):
    // at critical hp<=6 under live foes, OR at hp<=8 on exposed night surface when food>=18 already enables
    // natural regen, OR right after refuge rejected the bag with NO_FOOD when carrying only risky raw meat (e.g. chicken)
    // while not starving (food>4), do NOT stand still eating in the open!
    const onlyRiskyRaw = !have(FOOD) && have(/^(beef|porkchop|mutton|rabbit|cod|salmon|apple|bread|carrot|potato|melon_slice|sweet_berries|glow_berries|dried_kelp)$/) === 0
    // W200 (w199-l25/s1@12.1m): at hp<=8 while burning on open Nether ground (!sealed), NEVER eat in the open
    // BEFORE sealing cover (shelter(box)/ne_burrow) — eating takes 1.6s and fire kills mid-bite!
    const sealedHereNow = !!(sit.work && sit.work.sealed === true) || (typeof inSealedBurrow === 'function' && inSealedBurrow())
    const exposedNetherBurnEat = dim() === 'the_nether' && (state.health ?? 20) <= 8 &&
      (sit.onFire || state.onFire) && !fireproof && !sealedHereNow
    const exposedLowHpEat = exposedNetherBurnEat || (dim() === 'overworld' && (
      ((state.health ?? 20) <= 6 && (sit.foes ?? 0) > 0) ||
      ((state.health ?? 20) <= 8 && (state.food ?? 20) >= 18 && sit.surface && sit.night) ||
      (refugeNoFood && onlyRiskyRaw && (state.food ?? 20) > 4)
    ))
    if (!exposedLowHpEat && (have(FOOD) || have(RAW)) && (state.food ?? 20) < 20) await act('eat')
    if ((state.health ?? 0) >= minHp) return
    if (dim() === 'overworld' && state.playPolicy?.mode !== 'speedrun' && sit.night && sit.foes === 0 && !sit.buried) {
      await readMemory()
      const sb = known.spawnBed
      const closeBed = sb && state.pos && Math.hypot(sb.x - state.pos.x, sb.y - state.pos.y, sb.z - state.pos.z) <= 8
      if (closeBed || sit.bed || have(/_bed$/)) {
        log('восстановление ночью — сначала пробую ближайшую кровать')
        const r = await act('sleep', process.env.ND_ROUTE === '1' && have(/_bed$/) > 0 && !closeBed
          ? { untilMorning: true, take: true, timeoutSeconds: 120 }
          : { untilMorning: true, take: false, bunker: false, invite: false, waitSeconds: 10, timeoutSeconds: 60 })
        await sense()
        if ((state.health ?? 0) >= minHp) return
        if (r.detail?.morning && !sit.night && !have(FOOD) && !have(RAW) && (state.food ?? 20) < 18) {
          setRestIdleUntil(gameClock.now() + 60000)
          await act('shelter', { mode: 'exit' })
          log('ночь пропущена — иду за едой, ожидание не восстановит хп')
          return
        }
      }
    }
    // Домой с малым хп — только если портал рядом: путь по Аду в 100+ бл. с 4–8 хп кончался смертью (s1c-A-7 06.10: хп 8 у спавнера,
    // «домой через портал» 170 бл., иссушитель на первых шагах). Далеко — в толщу на месте и лечиться (цена пути против риска).
    // И портал близко, но враги рядом или до него больше 8 бл. — тоже в толщу: путь к порталу в 29–60 бл. под ифритами и пиглинами
    // с 7–9 хп кончался смертью у самой рамы (b0-6-1, b1-6-2 14.10), а стояние 4 с в портале — под их ударами.
    const portalDist = !known.netherPortal || !state.pos ? Infinity : Math.hypot(known.netherPortal.x - state.pos.x, known.netherPortal.z - state.pos.z)
    const portalFar = portalDist > 8 || (sit.foes ?? 0) > 0
    // W197 (w196-l25/s2@15.1m fire on unclosable (12,64,64): ne_burrow "потолок открыт" -> shelter(box) "клетка не закрывается" ->
    // 0-move flee because foes===0 -> repeated same unclosable cell -> DIED): track unclosable Nether cell and step off it!
    const unclNe = rest['_unclosableNeCell']
    const onUnclosableNeCell = !!(unclNe && state.pos && (nowFireMs - unclNe.at) < 15000 &&
      Math.hypot(state.pos.x - unclNe.x, state.pos.y - unclNe.y, state.pos.z - unclNe.z) < 1.5)
    let boxFailedUnclosableNe = false
    if ((process.env.ND_NE_STAY === '1' || portalFar) && dim() === 'the_nether' && (have(FOOD) || (state.food ?? 0) >= 18)) {
      const alreadyInCover = (typeof inSealedBurrow === 'function' && inSealedBurrow()) || !!(sit.work && sit.work.sealed === true)
      const bw = alreadyInCover
        ? { detail: { ok: true, why: 'уже в закрытой коробке' } }
        : onUnclosableNeCell
          ? { detail: { ok: false, why: 'незакрываемая клетка — смещаюсь с точки' } }
          : await act('ne_burrow', { why: 'лечиться в Аду' })
      if (!alreadyInCover && !onUnclosableNeCell) await refresh()
      if (process.env.ND_HEAL_WORLD_STATE === '1' && (died || (state.health ?? 0) >= minHp)) return
      const bd = bw.detail || {}
      if (!died && dim() === 'the_nether' && (bd.ok || /уже в своём штреке|уже в закрытой коробке/.test(bd.why || ''))) {
        log(`в Аду мало хп — лечусь в толще${portalFar ? ' (портал далеко)' : ' (ND_NE_STAY)'}`)
        for (let i = 0; i < 12 && (state.health ?? 20) < minHp && !died; i++) {
          if ((state.food ?? 20) < 20 && (have(FOOD) || have(RAW))) await act('eat')
          if (process.env.ND_HEAL_WORLD_STATE === '1' && ((state.health ?? 0) >= minHp || (state.food ?? 20) < 18)) break
          const w = await act('wait', { seconds: 10 })
          if (w.status === 'interrupted' || (w.by && w.by.type === 'damage')) break
        }
        return
      }
      // W195 (w194-l3/s1@77.1m): when ne_burrow refuses in Nether dry fire ("тело в огне при малом хп")
      // while carrying >=6 building blocks, seal instant 0.4s shelter(box) and heal inside — NEVER open refugeRun!
      const onFireDryNe = !sit.inLava && (((sit.onFire || state.onFire) && !fireproof) || /тело в огне/.test(String(bd.why || '')))
      const boxBlocksNe = have(/^(cobblestone|cobbled_deepslate|dirt|netherrack|blackstone|stone|andesite|diorite|granite|tuff|sandstone|basalt|polished_basalt|soul_sand|soul_soil|nether_bricks|polished_blackstone_bricks|cracked_polished_blackstone_bricks)$|_planks$/)
      if (!died && dim() === 'the_nether' && !onUnclosableNeCell && onFireDryNe && boxBlocksNe >= 6) {
        log(`в Аду мало хп, нора не вышла (${bd.why || bd.pit || '?'}) в сухом огне — ставлю shelter(box), не открытый refuge`)
        const bxNe = await act('shelter', { mode: 'box' })
        await sense()
        if (!died && (typeof closedShelter === 'function' ? closedShelter(bxNe) : !!(bxNe && bxNe.detail && bxNe.detail.sealed))) {
          if (typeof markSealedBurrow === 'function') markSealedBurrow()
          for (let i = 0; i < 12 && (state.health ?? 20) < minHp && !died; i++) {
            if ((state.food ?? 20) < 20 && (have(FOOD) || have(RAW))) await act('eat')
            if (process.env.ND_HEAL_WORLD_STATE === '1' && ((state.health ?? 0) >= minHp || (state.food ?? 20) < 18)) break
            const w = await act('wait', { seconds: 10 })
            if (w.status === 'interrupted' || (w.by && w.by.type === 'damage')) break
          }
          return
        }
        if (/клетка не закрывается|в клетке стоит/.test(String(bxNe && bxNe.detail && bxNe.detail.stopped || ''))) {
          boxFailedUnclosableNe = true
          if (state.pos) rest['_unclosableNeCell'] = { x: state.pos.x, y: state.pos.y, z: state.pos.z, at: nowFireMs }
        }
      }
      // W199 (w198-l25/s2@42.6m Ghast at hp=9 on unclosable (-35,92,134)): even when hp>6, if ne_burrow +
      // shelter(box) just failed on an unclosable cell in Nether, step 5 bl. off it (maxFallHp:0) and retry box
      // BEFORE falling through to returnFromNether() or open refugeRun!
      if (!died && dim() === 'the_nether' && (boxFailedUnclosableNe || onUnclosableNeCell) && (state.health ?? 20) > 6 && state.pos) {
        const stepRotMid = ((rest['_unclNeRot'] || 0) + 1) % 4
        rest['_unclNeRot'] = stepRotMid
        const dirsMid = [[5, 0], [0, 5], [-5, 0], [0, -5]]
        const [mdx, mdz] = dirsMid[stepRotMid]
        log(`в Аду на незакрываемой клетке (хп ${Math.round(state.health ?? 0)}) — смещаюсь на 5 бл. (maxFallHp:0) перед укрытием`)
        await act('goto', { x: Math.round(state.pos.x + mdx), y: Math.round(state.pos.y), z: Math.round(state.pos.z + mdz), range: 2, descent: false, maxFallHp: 0, timeoutSeconds: 10 })
        await sense()
        if (!died && boxBlocksNe >= 6) {
          const bxMoved = await act('shelter', { mode: 'box' })
          await sense()
          if (!died && (typeof closedShelter === 'function' ? closedShelter(bxMoved) : !!(bxMoved && bxMoved.detail && bxMoved.detail.sealed))) {
            if (typeof markSealedBurrow === 'function') markSealedBurrow()
            return
          }
        }
      }
      // Нора не вышла, а враги рядом или портал дальше 64 бл. — путь домой под ними хуже коробки на месте (b8-5-2 14.10).
      // W200 (w199-l25/s2,s3, w199-l3/s3): в Аду вместо открытого refuge (который уводит с уступа в лаву/к бруту)
      // сначала пробуем быструю shelter(box) при >=6 блоках; если не вышло — контролируемый flee, а не refuge!
      if (!died && dim() === 'the_nether' && !boxFailedUnclosableNe && !onUnclosableNeCell && ((sit.foes ?? 0) > 0 || portalDist > 64)) {
        const hostileHere = (sit.foes ?? 0) > 0 || sit.onFire || (state.tactics?.threatLevel ?? 0) >= 1
        if (boxBlocksNe >= 6) {
          log(`в Аду мало хп, нора не вышла (${bd.why || bd.pit || '?'}) — ставлю shelter(box) вместо открытого refuge`)
          const bxNeFallback = await act('shelter', { mode: 'box' })
          await sense()
          if (!died && (typeof closedShelter === 'function' ? closedShelter(bxNeFallback) : !!(bxNeFallback && bxNeFallback.detail && bxNeFallback.detail.sealed))) {
            if (typeof markSealedBurrow === 'function') markSealedBurrow()
            for (let i = 0; i < 12 && (state.health ?? 20) < minHp && !died; i++) {
              if ((state.food ?? 20) < 20 && (have(FOOD) || have(RAW))) await act('eat')
              if (process.env.ND_HEAL_WORLD_STATE === '1' && ((state.health ?? 0) >= minHp || (state.food ?? 20) < 18)) break
              const w = await act('wait', { seconds: 10 })
              if (w.status === 'interrupted' || (w.by && w.by.type === 'damage')) break
            }
            return
          }
        }
        if (hostileHere) {
          log(`в Аду мало хп, нора/коробка не вышли (${bd.why || bd.pit || '?'}) — отрыв (flee), не открытый refuge`)
          await act('flee', { timeoutSeconds: 8, safeDist: 16 })
          return
        }
      }
    }
    if (dim() === 'the_nether' && (known.netherPortal || known.portal)) {
      // W179 (w178-l25 s3@21m: after blaze returned hp=2, food=17, 0 food on open spawner bridge 94 bl. from portal,
      // rest() jumped straight into returnFromNether()->nether_tunnel under Blazes -> DIED):
      // when critically wounded (hp<=6) far from portal (>12 bl.) in Nether under threat or at hp<=4 without food,
      // cover via ne_burrow / flee FIRST before attempting a long return trip; abort return if still under fire at hp<=4!
      const critNetherRisk = !died && !sit.inLava && (state.health ?? 20) <= 6 && portalDist > 12 &&
        ((sit.foes ?? 0) > 0 || (state.tactics?.threatLevel ?? 0) >= 1 || sit.onFire || ((state.health ?? 20) <= 4 && !have(FOOD) && !have(RAW) && (state.food ?? 20) < 18))
      if (critNetherRisk) {
        let covered = false
        const hasCoverTools = have(/_pickaxe$/) > 0 || have(/^(cobblestone|cobbled_deepslate|netherrack|blackstone|dirt|stone|basalt|nether_bricks)$|_planks$/) >= 4
        const stillOnFireRet = (sit.onFire || state.onFire) && !(state.fireResistance || (state.tactics && state.tactics.state && state.tactics.state.fireResistance))
        if (hasCoverTools && !stillOnFireRet && !boxFailedUnclosableNe && !onUnclosableNeCell) {
          log(`в Аду критически мало хп (${Math.round(state.health ?? 0)}) вдали от портала (${Math.round(portalDist)} бл.) — сначала ne_burrow до возврата`)
          const bw = await act('ne_burrow', { why: 'укрытие перед возвратом из Ада' })
          await sense()
          if (bw && bw.detail && (bw.detail.ok || /уже в своём штреке/.test(bw.detail.why || ''))) covered = true
        }
        if (!covered && !died) {
          const zf = rest['_zeroFleeNe']
          const zeroFleeHere = !!(zf && state.pos && (nowFireMs - zf.at) < 15000 &&
            Math.hypot(state.pos.x - zf.x, state.pos.y - zf.y, state.pos.z - zf.z) < 1.5)
          const boxBlocksCrit = typeof have === 'function'
            ? have(/^(cobblestone|cobbled_deepslate|netherrack|blackstone|dirt|stone|basalt|polished_basalt|nether_bricks|polished_blackstone_bricks|cracked_polished_blackstone_bricks)$|_planks$/)
            : 0
          if (zeroFleeHere && (state.health ?? 20) <= 6) {
            if (!boxFailedUnclosableNe && !onUnclosableNeCell && boxBlocksCrit >= 6 && !(sit.work && sit.work.floor === false)) {
              log(`в Аду повторный flee на той же клетке запрещён (хп ${Math.round(state.health ?? 0)}) — ставлю shelter(box)`)
              const bxZf = await act('shelter', { mode: 'box' })
              await sense()
              if (!died && (typeof closedShelter === 'function' ? closedShelter(bxZf) : !!(bxZf && bxZf.detail && bxZf.detail.sealed))) {
                if (typeof markSealedBurrow === 'function') markSealedBurrow()
                return
              }
            }
            if (!died && state.pos) {
              const stepRot = ((rest['_unclNeRot'] || 0) + 1) % 4
              rest['_unclNeRot'] = stepRot
              const dirs = [[3, 0], [0, 3], [-3, 0], [0, -3]]
              const [dx, dz] = dirs[stepRot]
              log(`в Аду повторный flee запрещён — сдвигаюсь на 3 бл. (maxFallHp:0)`)
              await act('goto', { x: Math.round(state.pos.x + dx), y: Math.round(state.pos.y), z: Math.round(state.pos.z + dz), range: 1, descent: false, maxFallHp: 0, timeoutSeconds: 6 })
              await sense()
            }
          } else {
            const fleePos0 = state.pos ? { x: state.pos.x, y: state.pos.y, z: state.pos.z } : null
            log(`в Аду критически мало хп (${Math.round(state.health ?? 0)}) на открытом — сначала flee, не nether_tunnel под огнём`)
            await act('flee', { timeoutSeconds: 8, safeDist: 16 })
            await sense()
            // W197 + W206: on 0-move flee at hp<=6, record zeroFleeNe (and if on an already-unclosable cell, step 5 bl. off).
            const fleeMoved = fleePos0 && state.pos ? Math.hypot(state.pos.x - fleePos0.x, state.pos.z - fleePos0.z) : 0
            if (!died && fleeMoved < 1 && state.pos && (state.health ?? 20) <= 6) {
              rest['_zeroFleeNe'] = { x: state.pos.x, y: state.pos.y, z: state.pos.z, at: typeof gameClock !== 'undefined' && typeof gameClock.now === 'function' ? gameClock.now() : 0 }
            }
            if (!died && (boxFailedUnclosableNe || onUnclosableNeCell) && fleeMoved < 1 && state.pos) {
              const stepRot = ((rest['_unclNeRot'] || 0) + 1) % 4
              rest['_unclNeRot'] = stepRot
              const dirs = [[5, 0], [0, 5], [-5, 0], [0, -5]]
              const [dx, dz] = dirs[stepRot]
              log(`в Аду flee не сдвинул с незакрываемой клетки — отхожу на 5 бл. (maxFallHp:0) для укрытия`)
              await act('goto', { x: Math.round(state.pos.x + dx), y: Math.round(state.pos.y), z: Math.round(state.pos.z + dz), range: 2, descent: false, maxFallHp: 0, timeoutSeconds: 10 })
              await sense()
            }
          }
        }
        if (died) return
        if ((state.health ?? 20) <= 4 && ((sit.foes ?? 0) > 0 || (state.tactics?.threatLevel ?? 0) >= 2)) {
          log(`в Аду хп ${Math.round(state.health ?? 0)} всё ещё под угрозой — дальний штрек домой откладываю`)
          setRestIdleUntil(gameClock.now() + 15000)
          return
        }
      }
      log('в Аду мало хп — домой через портал, лечиться там')
      if (await returnFromNether()) {
        if ((have(FOOD) || have(RAW)) && (state.food ?? 20) < 20) await act('eat')
        for (let i = 0; i < 12 && (state.health ?? 20) < minHp && !died; i++) {
          if ((process.env.ND_HEAL_WORLD_STATE === '1' || (state.health ?? 20) <= 4) && !have(FOOD) && !have(RAW) && (state.food ?? 20) < 18) break
          if (process.env.ND_HEAL_WORLD_STATE === '1' && (state.food ?? 20) < 18) break
          const w = await act('wait', { seconds: 10 })
          if (w.by && w.by.type === 'damage') break
          if ((state.food ?? 20) < 18 && (have(FOOD) || have(RAW))) await act('eat')
        }
        return
      }
    }
    if (dim() === 'the_nether' && !have(FOOD) && !have(RAW) && (state.food ?? 20) < 18 && !sit.foes) {
      log('в Аду мало хп, еды нет и врагов рядом нет — refuge не вылечит (NO_FOOD), ухожу к порталу')
      setRestIdleUntil(gameClock.now() + 60000)
      return
    }
    // W200: in the Nether under foes/fire/threat, NEVER fall through to open refugeRun
    // (can sprint off ledges into lava or die to Brutes) — seal fast shelter(box) if >=6 blocks, else bounded flee(8).
    // Peaceful foes===0 && !onFire && threatLevel===0 still allows calm healing (preserves campaign-nether.test.ts:225).
    if (dim() === 'the_nether' && !died && ((sit.foes ?? 0) > 0 || sit.onFire || (state.tactics?.threatLevel ?? 0) >= 1)) {
      const neEndBlocks = have(/^(cobblestone|cobbled_deepslate|dirt|netherrack|blackstone|stone|andesite|diorite|granite|tuff|sandstone|basalt|polished_basalt|soul_sand|soul_soil|nether_bricks|polished_blackstone_bricks|cracked_polished_blackstone_bricks)$|_planks$/)
      if (neEndBlocks >= 6 && !sit.inLava) {
        const bxEnd = await act('shelter', { mode: 'box' })
        await sense()
        if (!died && (typeof closedShelter === 'function' ? closedShelter(bxEnd) : !!(bxEnd && bxEnd.detail && bxEnd.detail.sealed))) {
          if (typeof markSealedBurrow === 'function') markSealedBurrow()
          return
        }
      }
      if (!died && (sit.foes ?? 0) > 0) await act('flee', { timeoutSeconds: 8, safeDist: 16 })
      return
    }
    if (!have(FOOD) && !have(RAW) && (state.food ?? 20) < 18 && sit.night && dim() === 'overworld') {
      await holeTillMorning()
      return
    }
    await refugeRun(`отлёжка: хп ${Math.round(state.health ?? 0)}`, { minHp, maxSeconds: 120 })
  } finally { setResting(false) }
}

let nightSatUntil = 0
async function holeTillMorning () {
  if (gameClock.now() < shelterFailUntil) return
  if (NIGHT_DOWN && gameClock.now() < nightSatUntil) { log('ночь: аварийно уже отсидел — работаю внизу'); setRestIdleUntil(Math.max(restIdleUntil, nightSatUntil)); return }
  if (!have(/_pickaxe$/)) await ensurePick()
  if (!(await restShelter())) return
  log(NIGHT_DOWN ? 'еды нет, ночь — авария: сижу в норе до 4 мин, потом работаю внизу' : 'еды нет, ночь — сижу в норе до утра')
  for (let k = 0; k < (NIGHT_DOWN ? 8 : 40) && !died; k++) {
    const w2 = await act('wait', { seconds: 30 })
    if (w2.by && w2.by.type === 'damage' && !died && !(await restShelter())) return
    await sense()
    if (!sit.night) break
  }
  if (NIGHT_DOWN && sit.night && !died) { nightIdleS += 240; setRestIdleUntil(gameClock.now() + 600000); nightSatUntil = gameClock.now() + 600000; log('ночь: 4 мин в норе — дальше работаю внизу, наверх не лезу'); return }
  log('еды нет — лечиться нечем, иду за едой')
  if (!died) await act('shelter', { mode: 'exit' })
}

const closedShelter = r => r.status === 'done' && r.detail?.sealed === true
async function restShelter () {
  let r = await act('shelter', { mode: 'enter', depth: 3 })
  if (!closedShelter(r) && !died) {
    const why = String((r.detail && r.detail.stopped) || r.error || '')
    await sense()
    if (sit.inWater || /вод/.test(why)) {
      for (let k = 0; k < 2 && !died && state.pos; k++) { await walkAway(12, k ? 1.2 : 0); await sense(); if (!sit.inWater) break }
    } else {
      try { await act('surface', { targetY: y() + 2, timeoutSeconds: 30, preferPillar: false }) } catch {}
    }
    if (!died) r = await act('shelter', { mode: 'enter', depth: 3 })
  }
  if (!closedShelter(r)) {
    await refresh()
    if (died) return false
    if ((state.health ?? 0) >= 8) { log(`нора не закрылась, хп ${Math.round(state.health)} — дальше без отлёжки`); setRestIdleUntil(gameClock.now() + 90000); return false }
    await shelterFailed('NO_SEAL', 'укрытие не закрыто — лечение ожиданием небезопасно')
    return false
  }
  return true
}

let shelterFailUntil = 0
let shelterRisks = 0
async function shelterFailed (klass, reason) {
  shelterRisks++
  shelterFailUntil = gameClock.now() + 180000
  setRestIdleUntil(Math.max(restIdleUntil, gameClock.now() + 90000))
  log(`РИСК укрытие:${klass} — ${reason}; не отключаюсь: ухожу от угроз и продолжаю (${shelterRisks}-й за запуск)`)
  await sense()
  if ((sit.foes > 0 || (state.health ?? 20) < 16) && !died) await refugeRun(`укрытие:${klass} — ${reason}`)
}
async function abortUnsafe (reason) {
  reason = `БЛОКЕР: ${reason}`
  log(reason)
  try { await call('stop') } catch (e) { log(`stop RPC-ОШИБКА ${e.message}`) }
  try { await call('disconnect', { reason }); setDetached(true) } catch (e) { log(`disconnect RPC-ОШИБКА ${e.message}`) }
  const error: any = new Error(reason)
  error.stopCampaign = true
  throw error
}

let guarding = false
let nightWorkSaidAt = 0
async function nightGuard (opts = {}) {
  if (guarding) return
  guarding = true
  try { await nightGuardBody(opts) } finally { guarding = false }
}
async function nightGuardBody ({ afterDeath = false, dusk = false } = {}) {
  await sense()
  if (dim() !== 'overworld') return
  if (state.playPolicy?.mode === 'speedrun') return
  if (sit.night || sit.dusk) await makeBed()
  await readMemory()
  const sb = known.spawnBed
  const sbFar = sb && state.pos ? Math.hypot(sb.x - state.pos.x, sb.z - state.pos.z) : Infinity
  const homeBed = sbFar <= (sit.night ? 24 : 96)
  const bed = have(/_bed$/) > 0 || sit.bed || homeBed
  if (!sit.night) nightHoles = 0
  const duskDown = dusk && NIGHT_DOWN2() && sit.dusk && sit.surface && !sit.night
  if (!(sit.night || duskDown || (sit.dusk && bed))) return
  if (!bed && !afterDeath && !duskDown && canWorkAtNight()) {
    if (gameClock.now() - nightWorkSaidAt > 60000) {
      log('ночь без видимых угроз: продолжаю работу; кровать — ближайшая цель охоты')
      nightWorkSaidAt = gameClock.now()
    }
    return
  }
  if (!sit.surface && !bed) {
    if (!sit.night) return
    if (NIGHT_DOWN) { await nightBelow('под крышей'); return }
    log('ночь, я под крышей — жду утра здесь')
    for (let i = 0; i < 40 && !died; i++) {
      await act('wait', { seconds: 30 })
      await sense()
      if (!sit.night) break
    }
    if (!died) await act('shelter', { mode: 'exit' })
    return
  }
  if (bed) {
    if (homeBed && sbFar > 6) {
      log(`к своей кровати-точке ${sb.x},${sb.y},${sb.z} (${Math.round(sbFar)} блоков)`)
      await goToward(sb, 3)
    }
    log(sit.night ? 'ночь — сплю' : 'сумерки — ставлю кровать, лягу с темнотой')
    await refresh()
    const nearHome = sb && state.pos ? Math.hypot(sb.x - state.pos.x, sb.z - state.pos.z) <= 8 : false
    const carry = !nearHome && have(/_bed$/) > 0
    const r = await act('sleep', { untilMorning: true, timeoutSeconds: 420, take: carry })
    if (r.detail && r.detail.morning) return
    if (/монстр/.test(String((r.detail && (r.detail.note || r.detail.stopped)) || r.error || '')) && have(/_bed$/) > 0) {
      await act('flee', { timeoutSeconds: 12 })
      const r2 = await act('sleep', { untilMorning: true, timeoutSeconds: 420, take: true })
      if (r2.detail && r2.detail.morning) return
    }
    if (/негде поставить кровать/.test(String((r.detail && (r.detail.stopped || r.detail.note)) || r.error || '')) && have(/_bed$/) > 0) {
      await walkAway(12)
      const r3 = await act('sleep', { untilMorning: true, timeoutSeconds: 420, take: true })
      if (r3.detail && r3.detail.morning) return
    }
    await sense()
    if (!sit.night) return
  }
  if (process.env.ND_NIGHT_BOX === '1' && !NIGHT_DOWN && !died && dim() === 'overworld') {
    log('ночь наверху без кровати — укрытие до рассвета')
    const r = await refugeRun('ночь наверху: до рассвета', { minHp: 20, untilDawn: true, force: true })
    await sense()
    if (died || !sit.night || (r && r.detail && r.detail.code === 'OK' && r.detail.how !== 'flee')) return
  }
  if (gameClock.now() < shelterFailUntil) return
  await sense()
  if (sit.foes > 0 && !died) {
    log(`ночь, врагов рядом ${sit.foes} — нору под ними не копаю, сперва ответ`)
    if (!NIGHT_DOWN) await afterRefuge()
    await sense()
    if (NIGHT_DOWN && sit.foes > 0 && !died) {
      const r = await act('refuge', { minHp: 16, maxSeconds: 60, stayIn: true, why: `ночь: врагов ${sit.foes} у норы — коробка и вниз из неё` })
      if (died) return
      if (r.detail && r.detail.stayed) {
        if (!have(/_pickaxe$/)) await ensurePick()
        const h = await act('shelter', { mode: 'enter', depth: 3 })
        if (died) return
        if (closedShelter(h)) { nightHoles++; await nightBelow('нора из коробки'); return }
        log('из коробки вниз не вышло — дальше по-старому')
      }
      await sense()
      if (!(r.detail && r.detail.stayed) && sit.foes > 0 && !died) { await afterRefuge(); await sense() }
    } else if (sit.foes > 0 && !died) await refugeRun(`ночь: врагов ${sit.foes} у норы`)
    if (died) return
  }
  log('ночь на поверхности — в нору до рассвета')
  if (!have(/_pickaxe$/)) await ensurePick()
  let s = await act('shelter', { mode: 'enter', depth: 3 })
  if (!closedShelter(s)) {
    for (let k = 0; k < 3; k++) {
      await walkAway(k ? 16 : 12, k ? 1.2 : 0)
      await sense()
      if (!sit.night) return
      if (!sit.inWater) break
    }
    if (!sit.inWater && !afterDeath && canWorkAtNight()) { log('на суше, угроз нет — работаю ночью'); return }
    s = await act('shelter', { mode: 'enter', depth: 3 })
  }
  if (!closedShelter(s)) { await shelterFailed('NIGHT', 'обе норы не закрыты — ночное ожидание небезопасно'); return }
  if (NIGHT_DOWN && !died) {
    nightHoles++
    if (nightHoles <= 2) { await nightBelow('нора закрыта'); return }
    log(`РИСК ночь: ${nightHoles}-я нора за ночь — наверху работать нельзя, жду утра в норе`)
  }
  for (let i = 0; i < 40; i++) {
    await act('wait', { seconds: 30 })
    if (died) return
    await sense()
    if (!sit.night) break
  }
  await act('shelter', { mode: 'exit' })
}
let nightHoles = 0
let nightIdleS = 0
async function nightBelow (why) {
  log(`ночь (${why}) — утра не жду, работаю внизу; хп ${Math.round(state.health ?? 0)}, еда ${state.food ?? '?'}`)
  const t0 = gameClock.now()
  for (let i = 0; i < 8 && !died; i++) {
    await sense()
    if (!sit.night || canWorkAtNight()) break
    if (sit.foes > 0) break
    const hp = state.health ?? 20
    const food = have(FOOD) || have(RAW)
    if (food && (state.food ?? 20) < 20 && hp < 16) { await act('eat'); continue }
    const heals = hp < 16 && ((state.food ?? 0) >= 18 || food)
    const emergency = hp < 10 && !food
    const capS = emergency ? 240 : 180
    if (!(heals || emergency) || gameClock.now() - t0 > capS * 1000) break
    if (i === 0) log(emergency ? `хп ${Math.round(hp)} и лечиться нечем — авария: сижу в норе (до ${capS / 60} мин)` : `хп ${Math.round(hp)} — отлёживаюсь (реген), до ${capS / 60} мин`)
    await act('wait', { seconds: 30 })
  }
  const s = Math.round((gameClock.now() - t0) / 1000)
  nightIdleS += s
  if (s >= 20) log(`ночь: ожидание ${s} с (за запуск ${nightIdleS} с) — дальше работа`)
}

async function recoverGuard () {
  await refresh()
  if (died) {
    setDied(false)
    for (let k = 0; k < 20 && (state.health ?? 0) <= 0; k++) { await sleep(500); await refresh() }
    if ((state.health ?? 0) <= 0) await abortUnsafe('возрождение не подтвердилось — действия мёртвым телом не начинаю')
    await refresh()
    if (Object.keys(state.inventory || {}).length >= 3) {
      log('умер, но вещи при мне (keep_inventory) — к делу')
      await sense()
      if (dim() === 'overworld' && sit.night && sit.surface) {
        log('ночь, я наверху после возрождения — в укрытие до рассвета')
        if (sit.foes > 0) await afterRefuge()
        await nightGuard({ afterDeath: true })
      }
      return
    }
    const worth = Object.keys(lostBag || {}).filter(k => /iron|gold|diamond|obsidian|bucket|_bed$|ender|blaze|shield|bow|arrow|flint_and_steel|netherite|emerald|cooked_/.test(k))
    const far = lostAt && state.pos ? Math.hypot(lostAt.x - state.pos.x, lostAt.z - state.pos.z) : 0
    if (!worth.length || far > 600) {
      log(`умер; за вещами не иду — ${worth.length ? `далеко (${Math.round(far)} блоков)` : 'ценного не было'}, собираю заново`)
      return
    }
    log(`умер — пробую забрать вещи (${worth.join(', ')}; ${Math.round(far)} блоков)`)
    const r = await act('recover', { timeoutSeconds: far > 300 ? 300 : 240 })
    if (r.detail && r.detail.stopped) log('за вещами не пройти — собираю заново')
  }
  // W27 (w26-l3-fullrun slot-1@107..110m): only walk back to the portal base chest if we actually stocked one
  // (`baseStocked`) AND it is within 16 vertical blocks (`|dy| <= 16`) — otherwise a bot climbing bare-handed
  // from a y=-54 portal for wood walks straight back down into dark caves/witches on every turn!
  const portalChestReachable = baseStocked && !!known.portal && portalFar() < 48 &&
    Math.abs((known.portal.y ?? y()) - y()) <= 16
  if (dim() === 'overworld' && portalChestReachable && !have(/_pickaxe$/)) await sense()
  if (dim() === 'overworld' && portalChestReachable && !have(/_pickaxe$/) && !sit.night) {
    if (portalFar() > 10) await act('goto', { x: known.portal.x, y: known.portal.y, z: known.portal.z, range: 3, timeoutSeconds: 40 })
    const t = await act('chest_take', { item: 'all' })
    if (t.status === 'done') { log('взял запас из сундука базы'); baseStocked = false }
  }
  if ((state.health ?? 20) < 12 && !resting) await rest()
  await homeLeash()
}

let baseStocked = false
async function baseDeposit () {
  if (!known.portal || dim() !== 'overworld') return
  if (portalFar() > 8) await goToward(known.portal, 4)
  await refresh()
  const list = await act('chest_list', {})
  if (list.status !== 'done') {
    if (!have('chest')) {
      if (have(/_planks$/) < 8) { const p = planksFor(); if (p) await craft(p, 8) }
      await craft('chest')
    }
    if (have('chest')) await act('place', { block: 'chest' })
  }
  const keep = { iron_ingot: 2, cobblestone: 96 }
  const put = []
  for (const [k, v] of (Object.entries(state.inventory || {}) as any)) {
    if (keep[k] !== undefined && v > keep[k]) put.push([k, v - keep[k]])
    else if (/^(raw_iron|raw_copper|raw_gold|diamond|lapis_lazuli|coal)$/.test(k)) put.push([k, v])
  }
  const food = Object.entries(state.inventory || {}).filter(([k]) => FOOD.test(k)).sort((a: any, b: any) => a[1] - b[1])
  let extra = have(FOOD) - 16
  for (const [k, v] of food) { if (extra <= 0) break; const n = Math.min(Number(v), extra); put.push([k, n]); extra -= n }
  if (have('stone_pickaxe') > 2) put.push(['stone_pickaxe', have('stone_pickaxe') - 2])
  for (const [item, count] of put) await act('chest_put', { item, count })
  if (put.length) { baseStocked = true; log(`база: в сундук — ${put.map(([k, n]) => k + '×' + n).join(', ')}`) }
}

export { rest, closedShelter, nightGuard, recoverGuard, baseDeposit }

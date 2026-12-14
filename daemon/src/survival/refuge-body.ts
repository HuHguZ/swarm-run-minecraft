import { desertHolePlan, ledgeBoxPlan, emergencyCoverWall, hasQuickLosCorner, CLOSE_ARCHERS, CLOSE_HOGLIN, TUNNEL_MELEE, blastResistantFiller, isCorridorAhead, isOnFire, isOnHotFloor, stepOffHotFloor, findNearbyWater, standCellOf, stepTo, standTop, grounded, refugeFoe, refugeLook, lookLine, toShore, chooseRefuge, planksFromLogs, outrun, buildMsOf, takeNiche, takeBox, holdOut, sitTight, waitClear, leaveBox, SIT_CAP_MS, openSkyOver } from './hold-out'
import { aliveHp, PILLAR, holePlan, HOLE_DEPTH, surface, REFUGE_FLEE_MS } from './surface-body'
import { worlds, sleep, xyz, travelXZ, inWater, findNearestLand, findSwimRoute, escapeWater, enterShelter, placeBlockAt, digUp, pickFiller, withTimeout, occupiedByEntity, exitShelter, sitOn, gameClock, Vec3 } from './enter-shelter'
async function refuge (session, ctl, p: any = {}) {
  const bot = session.bot
  const t0 = gameClock.now()
  const num = (v, d, lo, hi) => { const n = Number(v); return Number.isFinite(n) && v !== null && v !== '' ? Math.max(lo, Math.min(hi, n)) : d }
  const minHp = num(p.minHp, 16, 6, 20)
  const maxMs = num(p.maxSeconds, 120, p.shore ? 1 : 10, 300) * 1000
  const deadline = t0 + maxMs
  const hp0Val = typeof aliveHp === 'function' ? aliveHp(bot.health) : (Number(bot.health ?? 0) > 0 ? Math.max(1, Math.round(Number(bot.health ?? 0))) : 0)
  const out: any = { how: 'none', code: 'OK', hp0: hp0Val, why: p.why || undefined, steps: [] }
  // Смерть внутри отхода: возрождение тут же даёт хп 20, и отход писал «вылечился» (ревью Codex 02.10, 6 случаев) —
  // сверять номер смерти на входе и в итоге.
  const deathAt0 = (session.lastDeath && session.lastDeath.at) || 0
  Object.defineProperty(out, 'diedInside', { value: () => ((session.lastDeath && session.lastDeath.at) || 0) !== deathAt0, enumerable: false })
  // Сидеть до рассвета (кампания: ночь наверху без кровати, ND_NIGHT_BOX) — пересидка не только по врагам у стен.
  if (p.untilDawn) out.untilDawn = true
  // stayIn (кампания, ND_NIGHT_DOWN): из закрытой коробки не выходить — дальше вниз прямо из неё (нора под ногами,
  // крыша коробки над головой): ночью «укрытие → вниз работать», а не выход к тем, от кого прятался.
  if (p.stayIn) out.stayIn = true
  // Шаг — с секундой от начала отхода: где ушло время (рывок, стройка, еда).
  const step = s => { out.steps.push(`${((gameClock.now() - t0) / 1000).toFixed(1)}с ${s}`) }
  ctl.onAbort.push(() => { try { bot.pathfinder.setGoal(null) } catch {} try { bot.clearControlStates() } catch {} })
  try { if (typeof session.updateMovements === 'function') session.updateMovements() } catch {}

  // Кто и чем бил за время отхода (damage_event 1.21.11) — для разбора.
  const hurts = []
  const onHurt = pk => {
    if (!pk || !bot.entity || pk.entityId !== bot.entity.id || hurts.length >= 10) return
    let type = null
    try { type = (require('.././gamedata') as typeof import('.././gamedata')).damageTypeName(pk.sourceTypeId) } catch {}
    const src = pk.sourceCauseId > 0 && bot.entities ? bot.entities[pk.sourceCauseId - 1] : null
    // Откуда бил: смещение моба от нас (разбор «достают на столбе»).
    const off = src && src.position ? ` @${(src.position.x - bot.entity.position.x).toFixed(1)},${(src.position.y - bot.entity.position.y).toFixed(1)},${(src.position.z - bot.entity.position.z).toFixed(1)}` : ''
    hurts.push(`${((gameClock.now() - t0) / 1000).toFixed(1)}с ${type || pk.sourceTypeId}${src ? ' ' + (src.username || src.name) : ''}${off} y${bot.entity.position.y.toFixed(1)}${bot.entity.onGround ? '' : ' в воздухе'}`)
  }
  try { bot._client.on('damage_event', onHurt) } catch {}
  ctl.onAbort.push(() => { try { bot._client.removeListener('damage_event', onHurt) } catch {} })
  try {
    // Только выйти из воды на берег (кампания: утопленник бьёт, я в воде) — без коробки и лечения.
    if (p.shore) {
      out.how = 'shore'
      session._ndShoreEscape = ctl
      try {
        if (inWater(bot)) {
          const feet = bot.entity?.position?.floored?.()
          const underground = (typeof openSkyOver === 'function' && feet && !openSkyOver(bot, feet)) || (bot.entity?.position?.y ?? 64) < 55
          const headBlock = bot.entity?.position && typeof bot.blockAt === 'function' ? bot.blockAt(bot.entity.position.offset(0, 1.62, 0)) : null
          const headSubmerged = !!(headBlock && /water|kelp|seagrass/.test(headBlock.name || ''))
          const ceilingBlocked = !!(feet && typeof bot.blockAt === 'function' &&
            (bot.blockAt(feet.offset(0, 2, 0))?.boundingBox === 'block' || bot.blockAt(feet.offset(0, 3, 0))?.boundingBox === 'block'))
          let r: any = { ok: false }
          // W16-3a / W17B / W19 (w18-l2-ow slot-1): голова под водой под сплошным потолком (или под землёй при низком кислороде/хп) —
          // сразу пробиваем воздушный карман вместо траты 4–6 с кислорода в toShore до утопления.
          if ((headSubmerged && (ceilingBlocked || (underground && ((bot.oxygenLevel ?? 20) <= 16 || (bot.health ?? 20) <= 16)))) ||
              (underground && ceilingBlocked && ((bot.oxygenLevel ?? 20) <= 14 || (bot.health ?? 20) <= 14))) {
            const sysMod = require('../tactics/minecraft/system') as Partial<typeof import('../tactics/minecraft/system')>
            if (typeof sysMod?.digAirPocket === 'function') {
              const pocket = await sysMod.digAirPocket(bot, ctl)
              if (pocket.ok) {
                step(`воздушный карман под потолком (${pocket.how}, выкопано ${pocket.dug})`)
                r = { ok: true, pocket: pocket.how, target: xyz(bot.entity.position.floored()) }
              }
            }
          }
          // W126/s20 + W164 (w163-l3-fullrun s2@21.4m drown): all shore attempts share one deadline,
          // and when underground with head submerged we MUST reserve 2.5s before deadline for digAirPocket
          // so an 8s refuge(shore) call never expires inside toShore/escapeWater before cutting an air pocket!
          const airReserveMs = underground && headSubmerged ? 2500 : 0
          const canRetry = () => !r.ok && !r.shoreProgress && !ctl.aborted && (bot.health ?? 0) > 0 && gameClock.now() < deadline && inWater(bot)
          const shoreBudget = Math.max(0, deadline - gameClock.now() - airReserveMs)
          const shoreCapMs = Math.min(underground ? (headSubmerged ? 3000 : 6000) : 20000, shoreBudget)
          if (canRetry() && shoreCapMs >= 500) {
            if (underground || shoreCapMs < 20000) {
              const subCtl: any = { aborted: false, onAbort: [] as Array<() => void>, abort () { if (this.aborted) return; this.aborted = true; for (const fn of [...this.onAbort]) { try { fn() } catch {} } } }
              const forwardAbort = () => subCtl.abort()
              ctl.onAbort.push(forwardAbort)
              const timer = gameClock.setTimeout(() => subCtl.abort(), shoreCapMs)
              try { r = await toShore(session, subCtl, { step, timeoutMs: shoreCapMs }) }
              finally {
                gameClock.clearTimeout(timer)
                const idx = ctl.onAbort.indexOf(forwardAbort)
                if (idx >= 0) ctl.onAbort.splice(idx, 1)
              }
            } else {
              r = await toShore(session, ctl, { step, timeoutMs: shoreCapMs })
            }
          }
          if (canRetry() && (deadline - gameClock.now() - airReserveMs) >= 500) {
            const land = typeof findNearestLand === 'function' ? findNearestLand(bot, 24) : null
            // W19 (w18-l2-ow slot-1): под потолком затопленной пещеры "ближайшая суша" часто на поверхности выше на 8+ бл.
            // Плыть горизонтально в стену к недостижимой суше над сводом бессмысленно — сразу копаем воздушный карман.
            const landReachable = !!land && (!underground || !feet || (land.y <= feet.y + 3 && land.y >= feet.y - 3))
            if (landReachable || !underground) {
              r = await emergencySwimToLand(bot, ctl, Math.min(underground ? 4000 : 8000, Math.max(500, deadline - gameClock.now() - airReserveMs)), step)
            }
          }
          // W137/s14 (колодец (14,59,-1), сухой край (14,67,-2) в 8 бл. выше, кислород полный): toShore уже
          // не вышел и тело всё ещё в воде — прежде чем повторно карман, вскрываем путь вверх escapeWater'ом:
          // он копдит потолок/воздушный карман либо плывёт по маршруту на сушу/воздух. Это bracing-связь
          // shore-цикла (refuge IN_WATER ↔ мокрые дрейфы из danger.ts), а не просто сжигание кислорода.
          const swimBudget = Math.max(0, deadline - gameClock.now() - airReserveMs)
          if (canRetry() && typeof escapeWater === 'function' && inWater(bot) && swimBudget >= 500) {
            const swimMs = Math.min(underground && headSubmerged ? 2500 : 10000, swimBudget)
            try {
              const swim = await escapeWater(bot, ctl, { timeoutMs: swimMs, radius: 16, visibleOnly: true })
              if (swim && swim.ok) {
                step(`вышел из-под воды escapeWater (${swim.exit || swim.kind || 'swim'}, ${Math.round(swimMs)} ms)`)
                r = { ok: true, target: swim.target || xyz(bot.entity.position.floored()) }
              }
            } catch {}
          }
          // Затопленная пещера/водоносный слой без сухого берега рядом: копаем воздушный карман 1×2 в стену/потолок (W5-1b).
          if (canRetry()) {
            const sysMod = require('../tactics/minecraft/system') as Partial<typeof import('../tactics/minecraft/system')>
            if (typeof sysMod?.digAirPocket === 'function') {
              const pocket = await sysMod.digAirPocket(bot, ctl)
              if (pocket.ok) {
                step(`воздушный карман в затопленной пещере (${pocket.how}, выкопано ${pocket.dug})`)
                r = { ok: true, pocket: pocket.how, target: xyz(bot.entity.position.floored()) }
              }
            }
          }
          out.code = r.ok ? 'OK' : 'IN_WATER'
          out.target = r.target || undefined
          if (r.shoreProgress) out.shoreProgress = true
        }
      } finally {
        if (session._ndShoreEscape === ctl) delete session._ndShoreEscape
      }
      const rawHp = bot.health ?? 0
      const hp = typeof aliveHp === 'function' ? aliveHp(rawHp) : (rawHp > 0 ? Math.max(1, Math.round(rawHp)) : 0)
      out.hp = hp
      out.healed = rawHp >= minHp
      out.dry = !inWater(bot) && bot.entity?.onGround !== false
      out.seconds = Math.round((gameClock.now() - t0) / 100) / 10
      if (hurts.length) out.hurts = hurts
      if (rawHp <= 0 || out.diedInside()) { out.code = 'DIED'; out.healed = false }
      out.note = `берег: ${out.dry ? 'на суше' : 'в воде'}, хп ${out.hp0} → ${hp}, ${out.seconds} с`
      if (out.code !== 'OK') out.stopped = `${out.code}: ${out.note}`
      console.log('[refuge]', JSON.stringify(out))
      return out
    }
    return await refugeBody(session, ctl, { t0, minHp, deadline, out, step, hurts })
  } finally {
    try { bot._client.removeListener('damage_event', onHurt) } catch {}
  }
}

// Отход (refugeBody): прежние `let` (оценка a, выбор pick, сидение hold, выход exitRes, first) и параметры — поля объекта
// rf (RefugeRun), прежняя стрелка spiderFirst — функция с rf. Способы укрытия по порядку — tryRefuge: 'next' — следующий
// способ (прежний continue), 'stop' — конец перебора (прежний break).
interface RefugeRun {
  session: any
  ctl: any
  bot: any
  flee: typeof import('.././flee')
  t0: number
  minHp: number
  deadline: number
  out: any
  step: (s: string) => void
  hurts: any[]
  a: any
  pick: any
  hold: any
  exitRes: any
  first: boolean
}
type RefugeTurn = 'next' | 'stop' | undefined

async function refugeBody (session, ctl, { t0, minHp, deadline, out, step, hurts }: any) {
  const bot = session.bot
  const flee: typeof import('.././flee') = require('.././flee')
  const rf: RefugeRun = { session, ctl, bot, flee, t0, minHp, deadline, out, step, hurts, a: null, pick: null, hold: null, exitRes: null, first: true }
  session._refugeActive = ctl
  try {
    await lookAround(rf)
    rf.pick = chooseRefuge(rf.a)
    if (rf.pick.how !== 'pocket' && !(rf.a.sealDoor && rf.pick.how === 'box')) {
      await spiderFirst(rf)
      await closeArcherFirst(rf)
      await tunnelPlugFirst(rf)
      await hoglinFirst(rf)
      await planksFirst(rf)
      await breakAway(rf)
    }
  } finally {
    if (session._refugeActive === ctl) delete session._refugeActive
  }
  out.choice = rf.pick.why

  // Способ, за ним откаты. Не встал первый, а ходячий уже рядом (≤ 8 бл.) — сразу
  const canBuild = !!(rf.a.niche && rf.a.blocks >= 2) || !!(rf.a.cell && rf.a.canBreakOut) || !!rf.a.pillar
  const holeAllowed = !!rf.a.hole && (!rf.a.hole.desert || !canBuild) &&
    (!rf.a.shooters || (rf.a.nether && (process.env.ND_NE_REFUGE_HOLE === '1' || !!rf.a.ghastThreat)) || (!rf.a.nether && !canBuild && rf.a.hole.ms <= 4500))
  const alt = [rf.a.niche && rf.a.blocks >= 2 ? 'niche' : null, rf.a.cell && rf.a.canBreakOut ? 'box' : null, holeAllowed ? 'hole' : null, rf.a.pillar ? 'pillar' : null].filter(Boolean)
  // При stayIn=true с запасом блоков >= 16 и без врагов вплотную не откатываться в слепое бегство в темноту (W13-3c, Slot 1).
  const stayInNoFlee = !!out.stayIn && (rf.a.blocks ?? 0) >= 16 &&
    !rf.a.lava && !rf.a.water && !rf.a.hotFloor && !rf.a.creeper &&
    (!rf.a.nearest || rf.a.nearest.d > 3.5) && (rf.a.foes ?? 0) === 0
  const order = rf.pick.how === 'flee' || rf.pick.how === 'pocket'
    ? (stayInNoFlee ? [rf.pick.how] : [rf.pick.how, 'flee'])
    : (stayInNoFlee ? [rf.pick.how, ...alt.filter(h => h !== rf.pick.how)] : [rf.pick.how, ...alt.filter(h => h !== rf.pick.how), 'flee'])
  for (const how of order) {
    if (await tryRefuge(rf, how) === 'stop') break
  }

  // Если ни укрытие, ни отрыв не вышли (CORNERED):
  // 1) При видимом стрелке (скелет/ведьма) или наступающем ближнем мобе (<= 4.5 бл., пиглин/брут/зомби в штреке) и блоках ≥ 2 — поставить экстренный 1–2-блочный заслон (W11, W14-2b).
  // 2) При ближнем мобе вплотную (≤ 3 бл.) и оружии в сумке — отбросить его ударом меча (W10-3, Slot 3).
  if ((out.how === 'none' || out.code === 'CORNERED') && !ctl.aborted && (bot.health ?? 0) > 0 && !rf.a.creeper && typeof flee?.hostilesAround === 'function' && typeof bot.blockAt === 'function') {
    if ((rf.a?.blocks ?? 0) >= 2 && typeof emergencyCoverWall === 'function') {
      const assess: typeof import('.././assess') = require('.././assess')
      const nearHostiles = flee.hostilesAround(bot, 18).filter(h => refugeFoe(bot, h.e, session))
      const shooter = nearHostiles.find(h =>
        h.doc.range && h.d <= h.doc.range &&
        /^(skeleton|stray|bogged|parched|pillager|witch)$/.test(h.e.name || '') && assess.inSight(bot, h.e))
      const tunnelFoe = !shooter && nearHostiles.find(h =>
        h.d <= 4.5 && Math.abs(h.e.position.y - bot.entity.position.y) <= 2.5 &&
        h.doc.radius > 0 && h.e.name !== 'creeper')
      const plugTarget = shooter || tunnelFoe
      if (plugTarget) {
        const wall = await emergencyCoverWall(session, ctl, plugTarget, step)
        if (wall.placed > 0) out.placed = (out.placed || 0) + wall.placed
      }
    }
    if (!ctl.aborted && (bot.health ?? 0) > 0) {
      const closeFoe = flee.hostilesAround(bot, 4).find(h =>
        refugeFoe(bot, h.e, session) && h.d <= 3.0 && h.doc.radius > 0 && !/^(creeper|piglin_brute)$/.test(h.e.name || ''))
      if (closeFoe && await shoveCloseFoe(bot, closeFoe.e, ctl)) step(`удар отброса по ${closeFoe.e.name}`)
    }
  }

  await fleeAfterExit(rf)
  return refugeOutcome(rf)
}

// Где стоим: оценка места; в огне/на магме — вон из него и потушиться, в воде — к берегу или на сушу.
async function lookAround (rf: RefugeRun) {
  const { session, ctl, bot, out, step } = rf
  const lookOpts = { stayIn: !!out.stayIn }
  // Клетка ног — с пола: в прыжке floored-клетка на блок выше, и вся оценка
  // (клетка коробки, нора) съезжает на уровень.
  try { bot.pathfinder.setGoal(null) } catch {}
  await (require('.././fortify') as typeof import('.././fortify')).landed(bot, 600)
  rf.a = refugeLook(session, lookOpts)
  out.look = lookLine(rf.a)
  out.lookMs = rf.a.ms

  if ((rf.a.lava || rf.a.hotFloor || rf.a.onFire) && !ctl.aborted) {
    const hasBucket = !rf.a.nether && !!bot.inventory?.items?.().some((i: any) => i?.name === 'water_bucket')
    if (rf.a.lava && hasBucket) {
      try {
        const lavaEsc: typeof import('../tactics/lava-escape') = require('../tactics/lava-escape')
        if (typeof lavaEsc?.canQuenchLava === 'function' && lavaEsc.canQuenchLava(bot)) {
          step('в лаве с ведром воды — тушу')
          await lavaEsc.quenchLavaWithWater(session, ctl)
        }
      } catch {}
    }
    if (!ctl.aborted && (rf.a.lava || rf.a.hotFloor || (rf.a.onFire && hasBucket))) {
      step(rf.a.hotFloor ? 'на магме — схожу с неё' : rf.a.lava ? 'в огне — вон из него' : 'горю — тушусь водой')
      try {
        if (session.director && typeof session.director.escapeFire === 'function') await session.director.escapeFire()
        else {
          const fireMod: typeof import('../director/fire') = require('../director/fire')
          if (typeof fireMod?.escapeFire === 'function') await fireMod.escapeFire(session, ctl)
        }
      } catch {}
    }
    if (!ctl.aborted && typeof isOnHotFloor === 'function' && isOnHotFloor(bot) && typeof stepOffHotFloor === 'function') {
      if (await stepOffHotFloor(bot, ctl, 1200)) step('сошёл с магмы на безопасный пол')
    }
    if (!ctl.aborted && !rf.a.nether && !rf.a.lava && !rf.a.foeClose && typeof isOnFire === 'function' && isOnFire(bot) &&
        typeof findNearbyWater === 'function' && typeof stepTo === 'function') {
      const waterCell = findNearbyWater(bot, 6)
      if (waterCell) {
        step(`горю — иду тушиться в воду ${waterCell.x},${waterCell.y},${waterCell.z}`)
        await stepTo(bot, ctl, waterCell, 1500)
      }
    }
    rf.a = refugeLook(session, lookOpts)
  }
  if (rf.a.water && !ctl.aborted && process.env.ND_REFUGE_SHORE !== '0') {
    // Из воды — на берег подальше от утопленников (toShore), а не «всплыть»: тело оставалось в воде.
    step('в воде — плыву к берегу')
    session._ndShoreEscape = ctl
    try {
      const r = await toShore(session, ctl, { step })
      step(`берег: ${r.ok ? 'на суше' : 'не вышел'} за ${r.seconds} с`)
    } catch (e) { step(`берег: ${e.message}`) }
    finally { if (session._ndShoreEscape === ctl) delete session._ndShoreEscape }
    await (require('.././fortify') as typeof import('.././fortify')).landed(bot, 600)
    rf.a = refugeLook(session, lookOpts)
  }
  if (rf.a.water && !ctl.aborted) {
    // Из воды — к суше, как campaign.rest: открытый воздух важнее норы.
    step('в воде — выхожу на сушу')
    try {
      const r = await surface(session, ctl, { targetY: Math.floor(bot.entity.position.y) + 2, timeoutSeconds: 25, preferPillar: false })
      if (r && r.stopped) step(`суша: ${r.stopped}`)
    } catch (e) { step(`суша: ${e.message}`) }
    rf.a = refugeLook(session, lookOpts)
  }
}

// Паук вплотную, а с ним не больше одного ходячего — сперва бой (ND_REFUGE_SPIDER=1): от паука не оторваться в
async function spiderFirst (rf: RefugeRun) {
  const { session, ctl, bot, flee, step } = rf
  if (process.env.ND_REFUGE_SPIDER === '0' || ctl.aborted || (bot.health ?? 0) < 8 || !(require('.././items') as typeof import('.././items')).bestWeapon(bot)) return false
  const hs = flee.hostilesAround(bot, 10).filter(h => refugeFoe(bot, h.e, session))
  // Паук в 6 бл. — дойдёт за 1.5 с (3.9 бл/с, прыжок с 2–4): от него не оторваться и коробку при нём не закрыть.
  const sp = hs.find(h => /^(spider|cave_spider)$/.test(h.e.name) && h.d <= 6 && Math.abs(h.e.position.y - bot.entity.position.y) <= 3)
  // Только один на один: с зомби рядом бой с пауком тянется 7–8 с под его ударами (trap3/4: 12 → 0).
  const others = hs.filter(h => h !== sp && (h.doc.radius > 0 || h.doc.range) && h.d <= 8).length
  if (!sp || others > 0 || rf.a.creeper) return false
  {
    step(`${sp.e.name} вплотную (${sp.d.toFixed(1)} бл.) — сперва бой`)
    let r = null
    try { r = await (require('.././combat') as typeof import('.././combat')).fight(session, ctl, { target: '#' + sp.e.id, timeoutSeconds: 12, retreatAtHealth: 5, purpose: 'defense' }) } catch (e) { r = { error: e.message } }
    const hpNow = typeof aliveHp === 'function' ? aliveHp(bot.health) : (Number(bot.health ?? 0) > 0 ? Math.max(1, Math.round(Number(bot.health ?? 0))) : 0)
    step(`паук: ${r && (r.killed || (r.kills && r.kills.length)) ? 'убит' : String((r && (r.stopped || r.error)) || 'бой кончился').slice(0, 60)}, хп ${hpNow}`)
    await (require('.././fortify') as typeof import('.././fortify')).landed(bot, 600)
    rf.a = refugeLook(session, { stayIn: !!rf.out.stayIn })
    rf.pick = chooseRefuge(rf.a)
    return true
  }
}

// Блоков мало, а брёвна есть (начало игры: после дерева, до камня) — доски из брёвен в сетке 2×2 (~0.5 с на
async function planksFirst (rf: RefugeRun) {
  const { session, ctl, step } = rf
  if (process.env.ND_REFUGE_PLANKS !== '0' && !ctl.aborted && rf.a.blocks < 8 && !rf.a.nether &&
    (rf.pick.code === 'NO_BLOCKS' || rf.a.foeClose || (rf.pick.how === 'box' && rf.a.cell && rf.a.cell.blocks > rf.a.blocks))) {
    const made = await planksFromLogs(session, ctl, Math.ceil((8 - rf.a.blocks) / 4))
    if (made) {
      step(`доски из брёвен: +${made}`)
      rf.a = refugeLook(session, { stayIn: !!rf.out.stayIn })
      rf.pick = chooseRefuge(rf.a)
    }
  }
}

// Честный отбрасывающий удар лучшим оружием по ближнему мобу (≤ 3 бл.), когда отрыв/стройка зажаты вплотную (W10-3).
async function shoveCloseFoe (bot, foe, ctl): Promise<boolean> {
  if (!bot?.entity?.position || !foe?.position || foe.isValid === false || ctl?.aborted || typeof bot.attack !== 'function' || typeof bot.blockAt !== 'function') return false
  if (/^(creeper|piglin_brute)$/.test(foe.name || '')) return false
  const itemsMod = require('.././items') as typeof import('.././items')
  const weapon = typeof itemsMod?.bestWeapon === 'function' ? itemsMod.bestWeapon(bot) : null
  if (!weapon) return false
  const pickMod = require('.././pick') as typeof import('.././pick')
  const aimed = typeof pickMod?.aim === 'function' ? pickMod.aim(bot, foe, { range: 3.2 }) : null
  if (!aimed?.point) return false
  try {
    if (!bot.heldItem || bot.heldItem.type !== weapon.type) await bot.equip(weapon, 'hand').catch(() => {})
    if (ctl?.aborted) return false
    await bot.lookAt(aimed.point, true)
    if ((bot.food ?? 20) > 6) try { bot.setControlState('sprint', true) } catch {}
    bot.attack(foe)
    return true
  } catch {
    return false
  } finally {
    try { bot.setControlState('sprint', false) } catch {}
  }
}

// Ближний лучник (skeleton/stray/bogged/parched ≤ 5.5 бл.) в прямой пещере/коридоре без быстрого угла (W12-3b, Slot 4):
// поворот спиной и бег по прямой — верная смерть под стрелами; вместо этого:
// 1) при хп ≥ 12 с оружием один на один — сблизиться и убить в ближнем бою;
// 2) иначе при блоках ≥ 2 — сразу поставить 2-блочный щит между собой и скелетом (разрыв линии огня < 0.4 с).
async function closeArcherFirst (rf: RefugeRun): Promise<boolean> {
  const { session, ctl, bot, flee, out, step } = rf
  if (ctl.aborted || (bot.health ?? 0) <= 0 || rf.a?.creeper || rf.a?.pocket) return false
  if (typeof flee?.hostilesAround !== 'function' || typeof bot.blockAt !== 'function') return false
  const assess: typeof import('.././assess') = require('.././assess')
  const hs = flee.hostilesAround(bot, 10).filter(h => refugeFoe(bot, h.e, session))
  const archer = hs.find(h =>
    CLOSE_ARCHERS.test(h.e.name || '') && h.d <= 5.5 &&
    Math.abs(h.e.position.y - bot.entity.position.y) <= 2.5 && assess.inSight(bot, h.e))
  if (!archer) return false
  if (typeof hasQuickLosCorner === 'function' && hasQuickLosCorner(bot, archer.e.position, 3)) return false
  const others = hs.filter(h => h !== archer && (h.doc.radius > 0 || h.doc.range) && h.d <= 8).length
  const weapon = (require('.././items') as typeof import('.././items')).bestWeapon?.(bot)
  if ((bot.health ?? 0) >= 12 && weapon && others === 0) {
    step(`${archer.e.name} в ${archer.d.toFixed(1)} бл. в прямом коридоре — сближаюсь в ближний бой`)
    let r = null
    try {
      r = await (require('.././combat') as typeof import('.././combat')).fight(session, ctl, {
        target: '#' + archer.e.id, timeoutSeconds: 8, retreatAtHealth: 8, purpose: 'defense'
      })
    } catch (e: any) { r = { error: e?.message } }
    const hpNow = typeof aliveHp === 'function' ? aliveHp(bot.health) : (Number(bot.health ?? 0) > 0 ? Math.max(1, Math.round(Number(bot.health ?? 0))) : 0)
    step(`лучник: ${r && (r.killed || (r.kills && r.kills.length)) ? 'убит' : String((r && (r.stopped || r.error)) || 'бой кончился').slice(0, 60)}, хп ${hpNow}`)
    await (require('.././fortify') as typeof import('.././fortify')).landed(bot, 600)
    rf.a = refugeLook(session, { stayIn: !!out.stayIn })
    rf.pick = chooseRefuge(rf.a)
    return true
  }
  if ((rf.a?.blocks ?? 0) >= 2 && typeof emergencyCoverWall === 'function') {
    const wall = await emergencyCoverWall(session, ctl, archer, step)
    if (wall.placed > 0) {
      out.placed = (out.placed || 0) + wall.placed
      rf.a = refugeLook(session, { stayIn: !!out.stayIn })
      rf.pick = chooseRefuge(rf.a)
      return true
    }
  }
  return false
}

// В узком 1×2 штреке/коридоре при наступающем ближнем мобе (d <= 4.5: piglin/piglin_brute/wither_skeleton/zombie)
// и блоках >= 2 не тратить время на рывок в тупик — сразу заткнуть проход 1–2 блоками перед собой (W14-2b, Slot 4).
async function tunnelPlugFirst (rf: RefugeRun): Promise<boolean> {
  const { session, ctl, bot, flee, out, step } = rf
  if (ctl.aborted || (bot.health ?? 0) <= 0 || rf.a?.creeper || rf.a?.pocket || (rf.a?.blocks ?? 0) < 2) return false
  if (typeof flee?.hostilesAround !== 'function' || typeof bot.blockAt !== 'function') return false
  if (typeof isCorridorAhead !== 'function' || typeof emergencyCoverWall !== 'function') return false
  const meleeRx = typeof TUNNEL_MELEE !== 'undefined' ? TUNNEL_MELEE : /^(piglin|piglin_brute|wither_skeleton|zombie|zombie_villager|husk|drowned|vindicator|hoglin|zoglin|spider|cave_spider)$/
  const foe = flee.hostilesAround(bot, 6).find(h =>
    refugeFoe(bot, h.e, session) && h.d <= 4.5 &&
    Math.abs(h.e.position.y - bot.entity.position.y) <= 2.5 &&
    meleeRx.test(h.e.name || '') && isCorridorAhead(bot, h.e.position))
  if (!foe) return false
  const wall = await emergencyCoverWall(session, ctl, foe, step)
  if (wall.placed > 0) {
    out.placed = (out.placed || 0) + wall.placed
    rf.a = refugeLook(session, { stayIn: !!out.stayIn })
    rf.pick = chooseRefuge(rf.a)
    return true
  }
  return false
}

// W16-1b (Slot 2): ближний hoglin/zoglin (<= 5.5 бл.) при низком потолке (столб недоступен) и блоках >= 2 —
// сразу поставить 2-блочный заслон перед ним (хитбокс 1.4 не проходит) вместо рывка в CORNERED.
async function hoglinFirst (rf: RefugeRun): Promise<boolean> {
  const { session, ctl, bot, flee, out, step } = rf
  if (ctl.aborted || (bot.health ?? 0) <= 0 || !rf.a?.closeHoglin || rf.a?.creeper || rf.a?.pocket) return false
  if (rf.pick?.how === 'pillar' || rf.a?.hoglinPillar || rf.a?.pillar) return false
  if ((rf.a?.blocks ?? 0) < 2 || typeof emergencyCoverWall !== 'function' || typeof flee?.hostilesAround !== 'function') return false
  const hogRx = typeof CLOSE_HOGLIN !== 'undefined' ? CLOSE_HOGLIN : /^(hoglin|zoglin)$/
  const hog = flee.hostilesAround(bot, 6).find(h =>
    refugeFoe(bot, h.e, session) && h.d <= 5.5 && hogRx.test(h.e.name || '') &&
    Math.abs(h.e.position.y - bot.entity.position.y) <= 3)
  if (!hog) return false
  const wall = await emergencyCoverWall(session, ctl, hog, step)
  if (wall.placed > 0) {
    out.placed = (out.placed || 0) + wall.placed
    rf.a = refugeLook(session, { stayIn: !!out.stayIn })
    rf.pick = chooseRefuge(rf.a)
    return true
  }
  return false
}

// Он дойдёт раньше, чем встанут стены, — сперва оторваться: зомби 2.3 бл/с,
// мы спринтом 5.6. Два коротких рывка, потом строиться где стоим.
async function breakAway (rf: RefugeRun) {
  const { session, ctl, bot, flee, out, step } = rf
  // Ад, нора (ND_NE_REFUGE_HOLE): от брута/пиглина не оторваться — копать сразу, удар-другой до дна дешевле бега под ударами.
  if (rf.a.nether && rf.pick.how === 'hole' && process.env.ND_NE_REFUGE_HOLE === '1') return
  for (let k = 0; k < 2 && !ctl.aborted && outrun(rf.a, rf.pick.how); k++) {
    const near = rf.a.nearest
    // От паука не оторваться — с ним бой (если он один на один), а не рывок.
    if (near && process.env.ND_REFUGE_SPIDER !== '0' && /^(spider|cave_spider)$/.test(near.name) && await spiderFirst(rf)) continue
    // Ближний лучник в прямом коридоре: не поворачиваться спиной, поставить щит и строиться (W12-3b, Slot 4).
    if (near && CLOSE_ARCHERS.test(near.name || '') && near.d <= 5.5 && await closeArcherFirst(rf)) break
    // Моб уже вплотную (≤ 2.2 бл.): сперва отбросить его мечом, прежде чем поворачиваться спиной (W10-3).
    if (near && near.d <= 2.2 && !rf.a.creeper && near.name !== 'piglin_brute' && typeof bot.blockAt === 'function') {
      const targetEntity = near.e || (typeof flee?.hostilesAround === 'function' ? flee.hostilesAround(bot, 4).find(h => h.e?.name === near.name && h.d <= 3.0)?.e : null)
      if (targetEntity && await shoveCloseFoe(bot, targetEntity, ctl)) step(`отбросил ${near.name} (${near.d} бл.) перед рывком`)
    }
    if (near) {
      step(`${near.name} в ${near.d} бл. дойдёт за ${(near.etaMs / 1000).toFixed(1)} с, стройка ~${(buildMsOf(rf.a, rf.pick.how) / 1000).toFixed(1)} с — сперва отрываюсь`)
    } else if (rf.a.owRanged) {
      step(`обстрел (${rf.a.owRanged.shots?.length ?? 1} стрелк.), стройка ~${(buildMsOf(rf.a, rf.pick.how) / 1000).toFixed(1)} с — сперва отрываюсь`)
    } else {
      step(`угроза рядом, стройка ~${(buildMsOf(rf.a, rf.pick.how) / 1000).toFixed(1)} с — сперва отрываюсь`)
    }
    const p0 = bot.entity.position.clone()
    const f = await flee.smartFlee(session, ctl, { timeoutMs: REFUGE_FLEE_MS, safeDist: 10 })
    const moved = bot.entity.position.distanceTo(p0)
    out.ran = (out.ran || 0) + Math.round(moved)
    await (require('.././fortify') as typeof import('.././fortify')).landed(bot, 600)
    rf.a = refugeLook(session, { stayIn: !!out.stayIn })
    rf.pick = chooseRefuge(rf.a)
    if (f.cornered || moved < 2) {
      // В тупике / 1×2 штреке рывок не сдвинул: при блоках >= 2 и враге <= 4.5 сразу заткнуть проход 1–2 блоками (W14-2b, Slot 4).
      if ((rf.a?.blocks ?? 0) >= 2 && !rf.a.creeper && typeof emergencyCoverWall === 'function' && typeof flee?.hostilesAround === 'function' && typeof bot.blockAt === 'function') {
        const advancing = flee.hostilesAround(bot, 5).find(h =>
          refugeFoe(bot, h.e, session) && h.d <= 4.5 && Math.abs(h.e.position.y - bot.entity.position.y) <= 2.5 &&
          h.doc.radius > 0 && h.e.name !== 'creeper')
        if (advancing) {
          const wall = await emergencyCoverWall(session, ctl, advancing, step)
          if (wall.placed > 0) {
            out.placed = (out.placed || 0) + wall.placed
            rf.a = refugeLook(session, { stayIn: !!out.stayIn })
            rf.pick = chooseRefuge(rf.a)
            break
          }
        }
      }
      if (f.cornered) { step('прижали — строюсь где стою'); break }
      const closeAfter = !rf.a.creeper && typeof flee?.hostilesAround === 'function' && typeof bot.blockAt === 'function'
        ? flee.hostilesAround(bot, 3.5).find(h =>
            refugeFoe(bot, h.e, session) && h.d <= 2.8 && h.doc.radius > 0 && !/^(creeper|piglin_brute)$/.test(h.e.name || '')) : null
      if (closeAfter && await shoveCloseFoe(bot, closeAfter.e, ctl)) step(`рывок не сдвинул (${moved.toFixed(1)} бл.) — отбросил ${closeAfter.e.name}, строюсь где стою`)
      else step(`рывок не сдвинул (${moved.toFixed(1)} бл.) — строюсь где стою`)
      break
    }
  }
}

// Один способ укрытия из перебора: откат на нору/столб — с новой оценкой места, дальше сам способ.
async function tryRefuge (rf: RefugeRun, how): Promise<RefugeTurn> {
  const { session, ctl, bot, flee, out, step } = rf
  if (ctl.aborted || (bot.health ?? 0) <= 0) return 'stop'
  // Откат (коробка не встала): место и мобы уже другие — если ходячий дойдёт
  if (!rf.first && (how === 'hole' || how === 'pillar')) {
    await (require('.././fortify') as typeof import('.././fortify')).landed(bot, 600)
    rf.a = refugeLook(session, { stayIn: !!out.stayIn })
    if (how === 'pillar' && (rf.a.onFire || rf.a.hotFloor || (typeof isOnFire === 'function' && isOnFire(bot)) || (typeof isOnHotFloor === 'function' && isOnHotFloor(bot)))) {
      step('столб отменён: горю или стою на магме')
      return 'next'
    }
    if (how === 'pillar' && rf.a.pillar?.upShaft) {
      step('прохода в сторону нет, враги ниже — поднимаюсь по колодцу')
      return pillarRefuge(rf)
    }
    // W166 (w165 s4@48.5m: hp 17->0 fleeing 2 cave zombies): a 2-3 block pillar puts us above zombie melee reach
    // in ~1s; do NOT discard pillar at d <= 8 when there are no shooters/creepers! Only skip hole at d <= 8 or
    // pillar when a shooter/creeper threatens or a mob is already overlapping our cell (d <= 2.2).
    if (how === 'pillar' && rf.a.pillar && !rf.a.shooters && !rf.a.creeper && (!rf.a.nearest || rf.a.nearest.d > 2.2)) {
      step(`столб против ближних (${rf.a.nearest ? `${rf.a.nearest.name} в ${rf.a.nearest.d} бл.` : 'врагов'}) вместо бегства`)
      return pillarRefuge(rf)
    }
    if (rf.a.nearest && rf.a.nearest.d <= 8) { step(`${how}: ${rf.a.nearest.name} в ${rf.a.nearest.d} бл. — не успеть, бегство`); return 'next' }
    if (!(how === 'hole' && rf.a.nether && rf.a.ghastThreat) && outrun(rf.a, how)) {
      const near = rf.a.nearest
      step(near ? `${how}: ${near.name} в ${near.d} бл. — сперва рывок` : `${how}: обстрел (${rf.a.owRanged?.shots?.length ?? 1} стрелк.) — сперва рывок`)
      const f = await flee.smartFlee(session, ctl, { timeoutMs: REFUGE_FLEE_MS, safeDist: 10 })
      out.ran = (out.ran || 0) + (f.ran || 0)
      await (require('.././fortify') as typeof import('.././fortify')).landed(bot, 600)
      rf.a = refugeLook(session, { stayIn: !!out.stayIn })
      if ((how === 'hole' && !rf.a.hole) || (how === 'pillar' && !rf.a.pillar)) return 'next'
    }
  }
  rf.first = false
  if (how === 'box' || how === 'niche') return boxRefuge(rf, how)
  if (how === 'pillar') {
    if (rf.a?.onFire || rf.a?.hotFloor || (typeof isOnFire === 'function' && isOnFire(bot)) || (typeof isOnHotFloor === 'function' && isOnHotFloor(bot))) {
      step('столб отменён: горю или стою на магме')
      return 'next'
    }
    return pillarRefuge(rf)
  }
  if (how === 'hole') return holeRefuge(rf)
  if (how === 'pocket') return pocketRefuge(rf)
  return fleeRefuge(rf)
}

async function boxRefuge (rf: RefugeRun, how): Promise<RefugeTurn> {
  const { session, ctl, bot, flee, t0, minHp, deadline, out, step } = rf
  // U2: Fight took the hands at the last roof block and jumped into the unfinished box. Only this bounded build owns
  // ordinary defence; healing/exit and urgent hazards retain normal arbitration. A replaced intent cannot keep it.
  let b
  session._refugeBuild = ctl
  try {
    b = how === 'niche' ? await takeNiche(session, ctl, rf.a, step) : await takeBox(session, ctl, rf.a, step, box => { out.box = box })
    // Если подход к соседней клетке у стены не вышел («до клетки не дошёл», W10-3 Slot 3 / W11 Slot 2),
    // пробуем закрыться прямо на месте (включая расширение на уступе через ledgeBoxPlan).
    if (!b && how === 'box' && !ctl.aborted && (bot.health ?? 0) > 0 && rf.a.cell && (rf.a.cell.dist ?? 0) > 0 && bot.entity?.position) {
      const fortify: typeof import('.././fortify') = require('.././fortify')
      const here = typeof standCellOf === 'function' ? standCellOf(bot) : (typeof fortify.feetCell === 'function' ? fortify.feetCell(bot) : bot.entity.position.floored())
      const need = typeof fortify.refugeNeed === 'function' ? fortify.refugeNeed(bot, here) : null
      const localCell = need && need.blocks <= (rf.a.blocks ?? 0)
        ? { cell: here, dist: 0, ...need }
        : (typeof ledgeBoxPlan === 'function' ? ledgeBoxPlan(bot, here, rf.a.blocks ?? 0) : null)
      if (localCell) {
        const localA = { ...rf.a, cell: localCell }
        b = await takeBox(session, ctl, localA, step, box => { out.box = box })
      }
    }
  }
  finally { if (session._refugeBuild === ctl) delete session._refugeBuild }
  if (!b) { rf.a = refugeLook(session, { stayIn: !!out.stayIn }); return 'next' }
  out.how = how
  out.cell = xyz(b.cell)
  out.placed = b.placed
  if (b.intruder) {
    // This box encloses its attacker too. Release construction first, then
    // use the existing physical wall exit and flight, without eating here.
    out.how = 'flee'
    out.breached = b.intruder
    out.code = 'CORNERED'
    rf.exitRes = await leaveBox(session, ctl, b, { why: 'breached' }, step)
    if (rf.exitRes?.ok && !ctl.aborted && (bot.health ?? 0) > 0 && gameClock.now() < deadline) {
      const f = await flee.smartFlee(session, ctl, { timeoutMs: Math.min(6000, deadline - gameClock.now()), safeDist: 12 })
      out.ran = (out.ran || 0) + (f.ran || 0)
      step(`из занятой коробки: ${f.mode}`)
      if (!ctl.aborted && f.mode === 'оторвался') out.code = 'OK'
    }
    return 'stop'
  }
  rf.hold = await holdOut(session, ctl, { kind: 'box', box: b, minHp, deadline, note: step })
  // No food means no healing. Return behind the confirmed walls so the
  // speedrun caller can choose work or food without reopening to the shooter.
  const noFoodWork = session.playPolicy?.mode === 'speedrun' && !out.untilDawn && rf.hold.why === 'no_food'
  if ((out.stayIn || noFoodWork) && rf.hold.why !== 'breached' && rf.hold.why !== 'died' && !ctl.aborted && (bot.health ?? 0) > 0 &&
    (require('.././fortify') as typeof import('.././fortify')).enclosure(bot, b.cell).sealed) {
    step('остаюсь в коробке — дальше вниз из неё')
    out.stayed = true
    return 'stop'
  }
  // Снаружи опасно, а коробка цела — сидеть (NO_FOOD/срок не повод выходить к ним).
  if ((sitOn() || out.untilDawn) && rf.hold.why !== 'breached' && rf.hold.why !== 'died' && (require('.././fortify') as typeof import('.././fortify')).enclosure(bot, b.cell).sealed) {
    const st = await sitTight(session, ctl, { at: b.cell, t0, box: b, step, untilDawn: out.untilDawn })
    if (st.sat) out.sat = Math.round(st.sat / 1000)
  }
  // Вскрыли — не ждать у дыры, выходить с дальней стороны.
  if (rf.hold.why !== 'breached' && (require('.././fortify') as typeof import('.././fortify')).enclosure(bot, b.cell).sealed) {
    const clear = await waitClear(session, ctl, b.cell, { deadline: Math.min(deadline + 20000, gameClock.now() + 30000), reach: 4, step })
    // Срок вышел и хп полное — не повод вскрывать целую коробку к толпе (как у норы ниже; Codex ne-deaths №4:
    // VR25-3 — вышел к 10 ифритам, VR26-1 — к эндерменам). Дальше — вниз/вбок из коробки, как stayIn.
    if (!clear && sitOn() && !ctl.aborted && (bot.health ?? 0) > 0 && (require('.././fortify') as typeof import('.././fortify')).enclosure(bot, b.cell).sealed) {
      step('у выхода враги — коробку не вскрываю, остаюсь')
      out.stayed = true
      return 'stop'
    }
  }
  rf.exitRes = await leaveBox(session, ctl, b, rf.hold, step)
  return 'stop'
}

async function pillarRefuge (rf: RefugeRun): Promise<RefugeTurn> {
  const { session, ctl, bot, minHp, deadline, out, step } = rf
  let pl
  const wantHeight = rf.a?.hoglinPillar?.height ?? (rf.a?.closeHoglin && rf.a?.pillar?.height ? rf.a.pillar.height : null)
  session._refugeActive = ctl
  try { pl = await takePillar(session, ctl, step, wantHeight) }
  finally { if (session._refugeActive === ctl) delete session._refugeActive }
  if (!pl) { rf.a = refugeLook(session); return 'next' }
  out.how = 'pillar'
  out.height = pl.height
  rf.hold = await holdOut(session, ctl, { kind: 'pillar', minHp, deadline, note: step, topY: Math.floor(bot.entity.position.y), stayIn: out.stayIn })
  if (ctl.aborted || (bot.health ?? 0) <= 0) return 'stop'
  if (out.stayIn && rf.hold.safeTop) {
    out.stayed = true
    step('остаюсь на столбе')
    return 'stop'
  }
  rf.exitRes = await leavePillar(session, ctl, step)
  return 'stop'
}

async function holeRefuge (rf: RefugeRun): Promise<RefugeTurn> {
  const { session, ctl, bot, t0, minHp, deadline, out, step } = rf
  let h
  session._refugeActive = ctl
  try { h = await takeHole(session, ctl, step) }
  finally { if (session._refugeActive === ctl) delete session._refugeActive }
  if (!h) { rf.a = refugeLook(session); return 'next' }
  out.how = 'hole'
  out.depth = h.depth
  rf.hold = await holdOut(session, ctl, { kind: 'hole', minHp, deadline, note: step })
  if (process.env.ND_NIGHT_WORK !== '0' && out.stayIn && !out.untilDawn && !h.open &&
      !/^(breached|died)$/.test(rf.hold.why) && !ctl.aborted && (bot.health ?? 0) > 0 && refugeLook(session).pocket) {
    step('остаюсь в закрытой норе — дальше работа')
    out.stayed = true
    return 'stop'
  }
  if ((sitOn() || out.untilDawn) && !h.open && rf.hold.why !== 'breached' && rf.hold.why !== 'died') {
    const st = await sitTight(session, ctl, { at: bot.entity.position.floored(), t0, step, untilDawn: out.untilDawn })
    if (st.sat) out.sat = Math.round(st.sat / 1000)
  }
  // Вылезать столбом, пока у края стоит ходячий, — голова выходит ему под руку
  const top = bot.entity.position.floored().offset(0, h.depth, 0)
  const clear = await waitClear(session, ctl, top, { deadline: Math.min(deadline + 30000, gameClock.now() + 30000), reach: 4, step })
  // Не ушли от края — наверх не лезть (ND_REFUGE_SIT): pool1 02.10 слот 18 — нора в штреке, «у выхода ждал 30 с —
  if (!clear && sitOn() && !h.open && rf.hold.why !== 'breached' && !ctl.aborted && (bot.health ?? 0) > 0) {
    step('у выхода ждут — наверх не лезу, остаюсь внизу')
    out.stayed = true
  } else if (!(rf.hold.why === 'breached' && (bot.health ?? 0) <= 4)) {
    rf.exitRes = await exitShelter(session, ctl, { depth: h.depth })
    if (rf.exitRes && rf.exitRes.stopped) step(`выход из норы: ${rf.exitRes.stopped}`)
  }
  return 'stop'
}

async function pocketRefuge (rf: RefugeRun): Promise<RefugeTurn> {
  const { session, ctl, bot, t0, minHp, deadline, out, step } = rf
  out.how = 'pocket'
  step(`сижу в замкнутом кармане (${rf.a.pocket} кл.)`)
  rf.hold = await holdOut(session, ctl, { kind: 'pocket', minHp, deadline, note: step })
  // W130/s5: у спавнера толпа снаружи сохранялась несколько минут. Когда цель
  // лечения достигнута, передаём следующий ход в укрытии, не вскрывая стену.
  const readyInNether = session.playPolicy?.mode === 'speedrun' && bot.game?.dimension === 'the_nether' &&
    rf.hold.why === 'healed' && bot.health >= minHp
  if ((readyInNether || (process.env.ND_NIGHT_WORK !== '0' && out.stayIn)) && !out.untilDawn &&
      !/^(breached|died)$/.test(rf.hold.why) && !ctl.aborted && (bot.health ?? 0) > 0 && refugeLook(session).pocket) {
    step('остаюсь в кармане — дальше работа')
    out.stayed = true
    return 'stop'
  }
  if ((process.env.ND_OW_NIGHT_BLOCKOFF === '1' && out.stayIn || session.playPolicy?.mode === 'speedrun') && !out.untilDawn && rf.hold.why === 'no_food' &&
    !ctl.aborted && (bot.health ?? 0) > 0 && refugeLook(session).pocket) {
    step('остаюсь в кармане — дальше работа или еда')
    out.stayed = true
    return 'stop'
  }
  if ((sitOn() || out.untilDawn) && rf.hold.why !== 'breached' && rf.hold.why !== 'died') {
    const st = await sitTight(session, ctl, { at: bot.entity.position.floored(), t0, step, untilDawn: out.untilDawn })
    if (st.sat) out.sat = Math.round(st.sat / 1000)
  }
  return 'stop'
}

// Бегство: оторваться, в тихом месте поесть; подошли — снова.
// W166 (w165 s4@48.5m: hp 17->0 fleeing 2 cave zombies for 10.2s): pass chaseExit when no creeper is present so
// smartFlee stops after 3s if cave zombies stay on our heels; recover via pillar / cover-wall+box / defensive fight
// instead of looping blind cave fleeing until death.
async function fleeRefuge (rf: RefugeRun): Promise<RefugeTurn> {
  const { session, ctl, bot, flee, minHp, deadline, out, step } = rf
  out.how = 'flee'
  if (rf.pick.code) out.code = rf.pick.code
  let defensiveTries = 0
  // Круги «оторваться — поесть»: зомби 2.3 бл/с, кусок 1.6 с — на круг один-два куска.
  for (let k = 0; k < 10 && !ctl.aborted && gameClock.now() < deadline && (bot.health ?? 0) > 0; k++) {
    session._refugeActive = ctl
    let f
    try {
      f = await flee.smartFlee(session, ctl, {
        timeoutMs: Math.min(15000, Math.max(3000, deadline - gameClock.now())),
        safeDist: 16,
        chaseExit: !rf.a?.creeper
      })
    }
    finally { if (session._refugeActive === ctl) delete session._refugeActive }
    out.ran = (out.ran || 0) + (f.ran || 0)
    step(`бегство: ${f.mode}`)
    if (!ctl.aborted && (bot.health ?? 0) > 0 && typeof inWater === 'function' && typeof bot.blockAt === 'function' && inWater(bot)) {
      await emergencySwimToLand(bot, ctl, Math.min(5000, Math.max(1000, deadline - gameClock.now())), step)
    }
    if ((f.chased || f.cornered) && !ctl.aborted && (bot.health ?? 0) > 0 && !rf.a?.creeper && defensiveTries < 2) {
      defensiveTries++
      const nowLook = typeof refugeLook === 'function' ? refugeLook(session, { stayIn: !!out.stayIn }) : rf.a
      if (nowLook) rf.a = nowLook
      // 1) Fast vertical pillar above melee reach when ceiling & blocks permit and no shooters/fire.
      if (rf.a?.pillar && !rf.a.shooters && !rf.a.creeper && !rf.a.onFire && !rf.a.hotFloor) {
        if (rf.a.nearest && rf.a.nearest.d <= 2.8 && typeof flee?.hostilesAround === 'function') {
          const close = flee.hostilesAround(bot, 4).find(h => refugeFoe(bot, h.e, session) && h.d <= 3.0 && h.doc.radius > 0 && !/^(creeper|piglin_brute)$/.test(h.e.name || ''))
          if (close && await shoveCloseFoe(bot, close.e, ctl)) step(`не оторваться — отбросил ${close.e.name} перед столбом`)
        }
        step('не оторваться в пещере — встаю на столб')
        const pr = await pillarRefuge(rf)
        if (pr === 'stop') return 'stop'
      }
      // 2) 2-block cover plug + box when blocks >= 2 and a melee pursuer is right behind us.
      if (!ctl.aborted && (bot.health ?? 0) > 0 && (rf.a?.blocks ?? 0) >= 2 && typeof emergencyCoverWall === 'function' && typeof flee?.hostilesAround === 'function' && typeof bot.blockAt === 'function') {
        const pursuer = flee.hostilesAround(bot, 5.5).find(h =>
          refugeFoe(bot, h.e, session) && h.d <= 5 && Math.abs(h.e.position.y - bot.entity.position.y) <= 2.5 &&
          h.doc.radius > 0 && h.e.name !== 'creeper')
        if (pursuer) {
          const wall = await emergencyCoverWall(session, ctl, pursuer, step)
          if (wall.placed > 0) {
            out.placed = (out.placed || 0) + wall.placed
            rf.a = typeof refugeLook === 'function' ? refugeLook(session, { stayIn: !!out.stayIn }) : rf.a
            if (rf.a?.cell && rf.a.canBreakOut) {
              const br = await boxRefuge(rf, 'box')
              if (br === 'stop') return 'stop'
            }
          }
        }
      }
      // 3) Armed and healthy enough (hp >= 8): turn and fight the pursuer instead of dying to backstabs.
      if (!ctl.aborted && (bot.health ?? 0) >= 8 && typeof flee?.hostilesAround === 'function') {
        const weapon = (() => { try { return (require('.././items') as typeof import('.././items')).bestWeapon?.(bot) } catch { return null } })()
        const melee = weapon ? flee.hostilesAround(bot, 6).find(h =>
          refugeFoe(bot, h.e, session) && h.d <= 6 && h.doc.radius > 0 && !/^(creeper|piglin_brute)$/.test(h.e.name || '')) : null
        if (melee) {
          step(`не оторваться (${f.mode}) — отбиваюсь от ${melee.e.name} в ближнем бою`)
          try {
            const combat: typeof import('.././combat') = require('.././combat')
            if (typeof combat?.fight === 'function') {
              await combat.fight(session, ctl, { target: '#' + melee.e.id, timeoutSeconds: 12, retreatAtHealth: 4, purpose: 'defense' })
            }
          } catch {}
          if (ctl.aborted || (bot.health ?? 0) <= 0) break
          if ((bot.health ?? 0) >= minHp) break
          continue
        }
      }
    }
    if (f.cornered) { out.code = 'CORNERED'; break }
    rf.hold = await holdOut(session, ctl, { kind: 'open', minHp, deadline, note: step })
    if (rf.hold.why !== 'contact') break
  }
  return 'stop'
}

// Вышел, а ходячие ждут у стен (ночью зомби не расходятся: H — 4 из 6 смертей
async function fleeAfterExit (rf: RefugeRun) {
  const { session, ctl, bot, flee, out, step } = rf
  if (rf.exitRes && out.how !== 'flee' && !ctl.aborted && (bot.health ?? 0) > 0) {
    const near = flee.hostilesAround(bot, 8).filter(h => refugeFoe(bot, h.e, session) && h.doc.radius > 0)
    if (near.length) {
      const f = await flee.smartFlee(session, ctl, { timeoutMs: 6000, safeDist: 12 })
      out.ran = (out.ran || 0) + (f.ran || 0)
      step(`после выхода (${near.length} рядом): ${f.mode}`)
    }
  }
}

// Итог.
function refugeOutcome (rf: RefugeRun) {
  const { session, ctl, bot, t0, minHp, out, hurts, hold, exitRes } = rf
  const rawHp = bot.health ?? 0
  const hp = typeof aliveHp === 'function' ? aliveHp(rawHp) : (rawHp > 0 ? Math.max(1, Math.round(rawHp)) : 0)
  out.hp = hp
  out.healed = rawHp >= minHp
  out.seconds = Math.round((gameClock.now() - t0) / 100) / 10
  if (hold) {
    if (hold.ate?.length) out.ate = hold.ate
    if (hold.patched) out.patched = hold.patched
    if (hold.breaches) out.breaches = hold.breaches
    out.held = hold.why
  }
  if (exitRes) out.out = exitRes.ok !== undefined ? exitRes.ok : exitRes.out
  // Оборвал не урон (его в прерываниях нет), а чужое намерение, чат или смерть.
  if (ctl.aborted) out.aborted = true
  if (hurts.length) out.hurts = hurts
  if (out.diedInside && out.diedInside()) out.healed = false
  if (rawHp <= 0 || (out.diedInside && out.diedInside())) out.code = 'DIED'
  else if (out.code === 'OK' && hold && hold.why === 'no_food' && !out.healed) out.code = 'NO_FOOD'
  else if (out.code === 'OK' && hold && hold.why === 'breached') out.code = 'CORNERED'
  else if (out.code === 'OK' && out.how === 'none') out.code = 'CORNERED'
  const words = { box: 'коробка', niche: 'ниша', hole: 'нора', pocket: 'карман', pillar: 'столб', flee: 'бегство', none: 'укрыться не вышло' }
  out.note = `${words[out.how]}: хп ${out.hp0} → ${hp}${out.healed ? '' : ` (до ${minHp} не дотянул${hold && hold.why === 'no_food' ? ' — лечиться нечем' : hold && hold.why === 'timeout' ? ' — время вышло' : ''})`}` +
    (out.ate ? `, съел ${out.ate.join(', ')}` : '') + `, ${out.seconds} с`
  if (out.code !== 'OK') out.stopped = `${out.code}: ${out.note}`
  try { session.journal.append('отход', `${out.note}; ${out.choice || ''}`, bot.entity.position) } catch {}
  console.log('[refuge]', JSON.stringify(out))
  return out
}

async function takeHole (session, ctl, step) {
  // Место могло смениться (рывок, коробка не встала) — нора копается ли здесь.
  const feet = (require('.././fortify') as typeof import('.././fortify')).feetCell(session.bot)
  const plan = holePlan(grounded(session.bot), session.mcData, feet) ||
    (typeof desertHolePlan === 'function' ? desertHolePlan(grounded(session.bot), session.mcData, feet) : null)
  if (!plan) { step('нора: здесь не копается'); return null }
  const depth = plan.depth || HOLE_DEPTH
  try {
    // После рывка тело где попало на клетке: sinkOne копает блок под floored-клеткой,
    // а стоит тело и на соседней — не проваливается. Сперва встать в центр.
    try { await (require('.././fortify') as typeof import('.././fortify')).centerInCell(session.bot) } catch {}
    const r = await enterShelter(session, ctl, { depth, torch: false, box: false, maxSwings: depth + 2, center: true })
    step(`нора: ${r.note || ''}`)
    if (r.sealed) return { depth: r.depth }
    // Крышка не встала (моб стоит в её клетке или в пустыне в сумке только сыпучий песок) — пробуем снова.
    for (let k = 0; k < 3 && !r.sealed && r.depth >= 2 && !ctl.aborted; k++) {
      await sleep(400)
      const top = session.bot.entity.position.floored().offset(0, 2, 0)
      const blastCap = worlds.worldOf(session.bot) === 'the_nether' && typeof blastResistantFiller === 'function'
        ? blastResistantFiller(session.bot, 1)?.item?.name || null : null
      const q = await placeBlockAt(session.bot, top, { timeoutMs: 600, steady: true, item: blastCap }).catch(() => ({ ok: false }))
      if (q.ok) { r.sealed = true; step('нора: крышку закрыл со второго раза') }
    }
    if (r.sealed) return { depth: r.depth }
    // Пустынный песок не держится над головой: если сбоку на дне есть твёрдый несыпучий потолок (песчаник/камень/земля),
    // прокапываем боковую нишу 1×2 и шагаем под него, закладывая шахту песком (W3-5).
    if (r.depth >= 2 && !ctl.aborted) {
      const bot = session.bot
      const here = bot.entity.position.floored()
      const FALL = /^(sand|red_sand|gravel)$/
      const pick = require('.././pick') as typeof import('.././pick')
      const tools = require('.././tools') as typeof import('.././tools')
      const alcove = (plan as any).alcove
      const sideOrder = alcove ? [[alcove.dx, alcove.dz], [1, 0], [-1, 0], [0, 1], [0, -1]] : [[1, 0], [-1, 0], [0, 1], [0, -1]]
      for (const [dx, dz] of sideOrder) {
        if (ctl.aborted) break
        const ceil = bot.blockAt(here.offset(dx, 2, dz))
        const w1 = bot.blockAt(here.offset(dx, 1, dz))
        const w0 = bot.blockAt(here.offset(dx, 0, dz))
        if (!ceil || ceil.boundingBox !== 'block' || FALL.test(ceil.name) || /water|lava/.test(ceil.name)) continue
        if (!w0 || !w1 || w0.name === 'bedrock' || w1.name === 'bedrock' || /water|lava/.test(w0.name) || /water|lava/.test(w1.name)) continue
        const digWall = async (blk: any) => {
          if (!blk || blk.boundingBox === 'empty') return true
          const aim = pick.blockAim(bot, blk.position, { range: 4.5, seeThrough: null })
          if (!aim) return false
          const best = tools.bestFor(bot, blk)
          if (!Number.isFinite(best.ms) || best.ms > 3000) return false
          if (best.item && bot.heldItem !== best.item) { try { await bot.equip(best.item, 'hand') } catch {} }
          try { await bot.lookAt(aim, true); await bot.dig(blk, false, null, ctl) } catch { return false }
          return bot.blockAt(blk.position)?.boundingBox !== 'block'
        }
        if (await digWall(w1) && await digWall(w0) && !ctl.aborted) {
          const yaw = Math.atan2(-dx, -dz)
          try {
            await bot.look(yaw, 0, true)
            bot.setControlState('forward', true)
            const until = gameClock.now() + 900
            while (!ctl.aborted && gameClock.now() < until && !bot.entity.position.floored().equals(here.offset(dx, 0, dz))) await sleep(50)
          } finally { bot.setControlState('forward', false) }
          if (bot.entity.position.floored().equals(here.offset(dx, 0, dz))) {
            // Заложить ствол шахты (даже песком — он стоит на дне шахты!)
            await placeBlockAt(bot, here, { timeoutMs: 500, steady: false }).catch(() => {})
            await placeBlockAt(bot, here.offset(0, 1, 0), { timeoutMs: 500, steady: false }).catch(() => {})
            step('нора: ушёл в боковую нишу под твёрдый потолок')
            return { depth: r.depth, alcove: true }
          }
        }
      }
    }
    // Открытая нора при ближних ходячих рядом — не укрытие: зомби сваливается в ствол сверху и бьёт в голову (J: 3 смерти).
    // Но дальний стрелок (parched/skeleton/stray/bogged в >3 бл.) не прыгает в ствол — на 2–3 вниз линия стрел уже перекрыта (W3-5).
    const walkers = (require('.././flee') as typeof import('.././flee')).hostilesAround(session.bot, 8)
      .filter(h => refugeFoe(session.bot, h.e, session) && h.doc.radius > 0 && (!h.doc.range || h.d <= 3))
    if (r.depth >= 2 && !walkers.length) { step('нора открыта, но на 2+ вниз и ближних ходячих нет — сижу'); return { depth: r.depth, open: true } }
    if (r.depth) await exitShelter(session, ctl, { depth: r.depth })
  } catch (e) { step(`нора: ${e.message}`) }
  return null
}

async function takePillar (session, ctl, step, wantOverride: number | null = null) {
  const bot = session.bot
  try { await (require('.././fortify') as typeof import('.././fortify')).centerInCell(bot) } catch {}
  const lift = standTop(bot, (require('.././fortify') as typeof import('.././fortify')).feetCell(bot))
  const want = Number.isFinite(wantOverride) && (wantOverride as number) > 0 ? Math.round(wantOverride as number) : (PILLAR + lift)
  if ((require('.././pack') as typeof import('.././pack')).buildCount(bot, worlds.worldOf(bot)) < want) { step(`столб: на ${want} блоков не хватает`); return null }
  const y0 = bot.entity.position.y
  // Ходячий вплотную толкает тело с прыжка: блок встаёт, а тело — рядом на земле
  // (G: «4 бл., ноги y150»). Сперва отбросить его ударом, как у стены коробки.
  try { await (require('.././fortify') as typeof import('.././fortify')).shoveNear(bot, 1.6) } catch {}
  let r
  try { r = await (require('.././build') as typeof import('.././build')).towerUp(bot, ctl, want, { sneak: true, fast: true }) } catch (e) { r = { placed: 0, why: [e.message] } }
  const rose = bot.entity.position.y - y0
  step(`столб: ${r.placed} бл., подъём ${rose.toFixed(1)}${r.why ? ' — ' + r.why.slice(0, 2).join('; ') : ''}`)
  // Верх — по телу, а не по счёту блоков.
  if (rose < want - 0.5) return null
  return { height: Math.round(rose), lift }
}

async function leavePillar (session, ctl, step) {
  const bot = session.bot
  if ((bot.health ?? 0) <= 0) return null
  const foes = (require('.././flee') as typeof import('.././flee')).hostilesAround(bot, 16).filter(h => refugeFoe(bot, h.e, session))
  let yaw = bot.entity.yaw
  if (foes.length) {
    const f = foes[0].e.position
    const dx = bot.entity.position.x - f.x
    const dz = bot.entity.position.z - f.z
    yaw = Math.atan2(-dx, -dz)
  }
  try {
    await bot.look(yaw, 0, true)
    bot.setControlState('forward', true)
    bot.setControlState('jump', true)
    await sleep(450)
  } catch {} finally { try { bot.clearControlStates() } catch {} }
  await (require('.././fortify') as typeof import('.././fortify')).landed(bot, 1500)
  const hpNow = typeof aliveHp === 'function' ? aliveHp(bot.health) : (Number(bot.health ?? 0) > 0 ? Math.max(1, Math.round(Number(bot.health ?? 0))) : 0)
  step(`слез со столба, хп ${hpNow}`)
  return { ok: true }
}

// Поставить 1–2 твёрдых блока на земле между телом и шипящим крипером (W7-3b).
// dy=0 ставится ПЕРВЫМ: один блок на уровне ног перекрывает 70–90% лучей взрыва (ServerExplosion.getSeenPercent)
// и даёт опору для dy=1 (разрыв видимости гасит SwellGoal).
async function placeCreeperBarrier (bot, c, ctl): Promise<{ put: number; cell: any }> {
  const buildMod = require('.././build') as typeof import('.././build')
  if (!buildMod.pickFiller(bot, { steady: true })) return { put: 0, cell: null }
  const me = bot.entity.position
  const feet = me.floored()
  const dx = c.position.x - me.x
  const dz = c.position.z - me.z
  const sx = Math.sign(dx)
  const sz = Math.sign(dz)
  const cands: any[] = []
  const seen = new Set<string>()
  const push = (pos: any) => {
    if (!pos) return
    const p = pos.floored()
    const k = `${p.x},${p.y},${p.z}`
    if (seen.has(k) || p.equals(feet)) return
    if (p.offset(0.5, 0.5, 0.5).distanceTo(me.offset(0, 1.62, 0)) > 4.2) return
    seen.add(k)
    cands.push(p)
  }
  const primary = Math.abs(dx) >= Math.abs(dz) ? new Vec3(sx || 1, 0, 0) : new Vec3(0, 0, sz || 1)
  const secondary = Math.abs(dx) >= Math.abs(dz) ? (sz ? new Vec3(0, 0, sz) : null) : (sx ? new Vec3(sx, 0, 0) : null)
  // 1) Immediate cardinal & midpoint cells between bot and creeper, then 2-step fallbacks when bot stands on a cell border (selfOccupied).
  push(feet.plus(primary))
  for (const t of [0.5, 0.65, 0.35]) push(new Vec3(me.x + dx * t, feet.y, me.z + dz * t))
  if (secondary) push(feet.plus(secondary))
  if (sx && sz) push(feet.plus(new Vec3(sx, 0, sz)))
  push(feet.plus(primary.scaled(2)))
  if (sx && sz) {
    push(feet.plus(new Vec3(sx, 0, sz * 2)))
    push(feet.plus(new Vec3(sx * 2, 0, sz)))
  }
  if (secondary) push(feet.plus(secondary.scaled(2)))
  for (const cell of cands) {
    if (ctl?.aborted) break
    let put = 0
    for (const dy of [0, 1]) {
      if (ctl?.aborted) break
      try {
        const r = await buildMod.placeBlockAt(bot, cell.offset(0, dy, 0), { timeoutMs: 350, honest: true, steady: true, ctl })
        if (r && r.ok) put++
        else if (dy === 0) break
      } catch { if (dy === 0) break }
    }
    if (put > 0) return { put, cell }
  }
  return { put: 0, cell: null }
}

async function dodgeCreeper (session, ctl, { id = null, minDist = 8, maxMs = 3000 }: any = {}) {
  const bot = session.bot
  const flee: typeof import('.././flee') = require('.././flee')
  const { stepSafe, keyDir }: typeof import('.././moves') = require('.././moves')
  const t0 = gameClock.now()
  const hp0 = typeof aliveHp === 'function' ? aliveHp(bot.health) : (Number(bot.health ?? 0) > 0 ? Math.max(1, Math.round(Number(bot.health ?? 0))) : 0)
  const set = (k, v) => { try { bot.setControlState(k, v) } catch {} }
  const stop = () => { for (const k of ['forward', 'back', 'left', 'right', 'jump', 'sprint']) set(k, false) }
  ctl.onAbort.push(stop)
  try { bot.stopDigging() } catch {}
  try { bot.pathfinder.setGoal(null) } catch {}
  const edgeGuard = (require('.././edges') as typeof import('.././edges')).guard(bot)
  // Ближний опасный крипер на каждом шаге: шипящий важнее, второй крипер не забывать (ревью Codex 02.10).
  const creeper = () => {
    let best = null
    for (const x of ((Object.values(bot.entities || {}) as any[]) as any)) {
      if (!x || x.name !== 'creeper' || !x.position || x.isValid === false) continue
      const d = x.position.distanceTo(bot.entity.position)
      if (d >= 9) continue
      let sw = false
      try { sw = flee.creeperSwelling(bot, x) } catch {}
      const score = d - (sw ? 4 : 0) - (x.id === id ? 0.5 : 0)
      if (!best || score < best.score) best = { e: x, d, score }
    }
    return best ? best.e : null
  }
  const startC = creeper()
  const startDist = startC ? startC.position.distanceTo(bot.entity.position) : 0
  let dist = null
  let plan = null
  let replanAt = 0
  let prevYaw = null
  let hits = 0
  let hitAt = 0
  let walled = false
  let wall = 0
  let lastPos = bot.entity.position.clone()
  let stuckSince = 0
  try {
    while (!ctl.aborted && gameClock.now() - t0 < maxMs && (bot.health ?? 0) > 0) {
      const c = creeper()
      if (!c) { dist = null; break }
      dist = c.position.distanceTo(bot.entity.position)
      if (dist >= minDist) break
      const now = gameClock.now()
      const swelling = (() => { try { return flee.creeperSwelling(bot, c) } catch { return false } })()
      const wetNow = typeof inWater === 'function' && typeof bot.blockAt === 'function' && inWater(bot)
      if (!plan || now >= replanAt) {
        const hs = flee.hostilesAround(bot, 16)
        plan = flee.pickDirection(bot, hs, prevYaw)
        // В извилистых пещерах прямые лучи pickDirection упираются в стены — ищем обход угла через BFS escapeRoute (W8-3b).
        if ((!plan || plan.run < 5) && process.env.ND_FLEE_ROUTE !== '0') {
          const r = flee.escapeRoute(bot, hs, 800, 14)
          if (r && (!plan || r.steps > plan.run)) plan = { yaw: r.yaw, run: r.steps, route: true }
        }
        replanAt = now + 250
        if (plan) prevYaw = plan.yaw
      }
      // Бежать некуда (лесенка, тупик), замедлены водой или за 0.4 с не оторвались от шипящего крипера (W7-3b/W8-3b):
      // сперва 1–2 блока заслона на земле (dy=0 первым глушит 70–90% взрыва), при отсутствии блоков — щит или спринт-удар с отбросом.
      const moved = bot.entity.position.distanceTo(lastPos)
      if (moved > 0.4) { lastPos = bot.entity.position.clone(); stuckSince = 0 } else if (!stuckSince) stuckSince = now
      const trapped = !plan ||
        (stuckSince && now - stuckSince > 350) ||
        (wetNow && dist <= 5.0) ||
        (swelling && now - t0 >= 400 && dist <= 5.0 && dist <= startDist + 1.0)
      if (trapped && dist <= 5.5 && !walled) {
        walled = true
        stop()
        const bar = await placeCreeperBarrier(bot, c, ctl)
        wall = bar.put
        if (bar.put) { await sleep(80); continue }
        const hasShield = bot.inventory?.slots?.[45]?.name === 'shield' && now >= (bot._ndShieldDisabledUntil || 0)
        if (hasShield) {
          const { shieldBlast }: typeof import('.././tactics/blast') = require('.././tactics/blast')
          await shieldBlast(session, ctl).catch(() => {})
          break
        }
      }
      if ((trapped || !plan || (stuckSince && now - stuckSince > 350)) && dist <= 3.6 && now - hitAt > 650) {
        const aimed = (require('.././pick') as typeof import('.././pick')).aim(bot, c)
        if (aimed && aimed.point) {
          stop()
          try {
            const w = (require('.././items') as typeof import('.././items')).bestWeapon(bot)
            if (w && (!bot.heldItem || bot.heldItem.type !== w.type)) await bot.equip(w, 'hand').catch(() => {})
            await bot.lookAt(aimed.point, true)
            if ((bot.food ?? 20) > 6) set('sprint', true)
            bot.attack(c)
            hits++
          } catch {}
          set('sprint', false)
          hitAt = gameClock.now()
          await sleep(100)
          continue
        }
      }
      const me = bot.entity.position
      const yaw = plan ? plan.yaw : Math.atan2(-(me.x - c.position.x), -(me.z - c.position.z))
      bot.look(yaw, 0, true).catch(() => {})
      const f = keyDir(bot, 'forward')
      set('forward', stepSafe(bot, f) || wetNow)
      set('sprint', (bot.food ?? 20) > 6)
      const ahead = bot.blockAt(me.offset(f.x * 0.8, 0, f.z * 0.8).floored())
      set('jump', !!(ahead && ahead.boundingBox === 'block') || wetNow)
      await sleep(50)
    }
  } finally {
    stop()
    edgeGuard.stop()
  }
  const rawHp = bot.health ?? 0
  const hp = typeof aliveHp === 'function' ? aliveHp(rawHp) : (rawHp > 0 ? Math.max(1, Math.round(rawHp)) : 0)
  const out: any = {
    how: 'dodge',
    // Фитиль гаснет только при d > 7 (SwellGoal.tick, MOBS.md §1): 7 ровно — ещё шипит.
    code: rawHp <= 0 ? 'DIED' : dist !== null && dist <= 7.2 ? 'CORNERED' : 'OK',
    hp0,
    hp,
    healed: rawHp >= 16,
    dist: dist === null ? null : Math.round(dist * 10) / 10,
    hits: hits || undefined,
    wall: wall || undefined,
    seconds: Math.round((gameClock.now() - t0) / 100) / 10
  }
  out.note = `крипер: ушёл на ${out.dist ?? '?'} бл. за ${out.seconds} с, хп ${hp0} → ${hp}`
  if (out.code !== 'OK') out.stopped = `${out.code}: ${out.note}`
  try { session.journal.append('отход', out.note, bot.entity.position) } catch {}
  return out
}

function runDodgeCreeper (session, p: any = {}) {
  return session.runIntent('refuge', ctl => {
    session.require()
    return dodgeCreeper(session, ctl, p)
  }, { timeoutMs: 8000, interruptOn: ['chat', 'death', 'kicked', 'disconnected'] })
}

function runRefuge (session, p: any = {}) {
  const secs = Math.max(10, Math.min(300, Number(p.maxSeconds) || 120))
  return session.runIntent('refuge', ctl => {
    session.require()
    ctl.entry = session.current
    return refuge(session, ctl, p)
  }, { timeoutMs: (Math.max(secs, sitOn() || p.untilDawn ? SIT_CAP_MS / 1000 : 0) + 60) * 1000, interruptOn: ['chat', 'death', 'kicked', 'disconnected'], params: p })
}

// Прямой заплыв к ближайшей сухой клетке с удержанием jump (плавучесть + выход на уступ берега), если toShore не нашёл путь (W4-3).
async function emergencySwimToLand (bot, ctl, timeoutMs = 8000, step: (s: string) => void = () => {}) {
  const t0 = gameClock.now()
  const land = (typeof findNearestLand === 'function' ? findNearestLand(bot, 32) : null) ||
    (bot._ndLastDryGround && (require('../movement/water') as typeof import('../movement/water')).rememberedSurfaceLand(bot))
  const fleeMod = require('.././flee') as typeof import('.././flee')
  const dry = () => !inWater(bot) && !!bot.entity?.onGround
  const set = (k: string, v: boolean) => { try { bot.setControlState(k, v) } catch {} }
  const stop = () => { for (const k of ['forward', 'back', 'left', 'right', 'jump', 'sprint']) set(k, false) }
  step(land ? `прямой заплыв к суше ${xyz(land)}` : 'прямой заплыв от утопленника к берегу')
  let lastPos = bot.entity.position.clone()
  let stuckMs = 0
  let sidestep: 'left' | 'right' = 'left'
  try {
    while (!ctl.aborted && gameClock.now() - t0 < timeoutMs && (bot.health ?? 0) > 0 && !dry()) {
      const me = bot.entity.position
      let dx = 0, dz = 0
      if (land) {
        dx = land.x + 0.5 - me.x
        dz = land.z + 0.5 - me.z
      } else {
        const foes = fleeMod.hostilesAround(bot, 16)
        if (foes.length) {
          for (const h of foes) {
            const vx = me.x - h.e.position.x, vz = me.z - h.e.position.z, n = Math.hypot(vx, vz) || 1
            dx += vx / n; dz += vz / n
          }
        } else {
          dx = -Math.sin(bot.entity.yaw || 0); dz = -Math.cos(bot.entity.yaw || 0)
        }
      }
      const yaw = Math.hypot(dx, dz) > 1e-4 ? Math.atan2(-dx, -dz) : (bot.entity.yaw || 0)
      await bot.look(yaw, 0, true).catch(() => {})
      if (me.distanceTo(lastPos) > 0.35) { lastPos = me.clone(); stuckMs = 0 } else stuckMs += 100
      set('forward', true)
      set('jump', true)
      set('sprint', false)
      if (stuckMs >= 700) {
        set(sidestep, true)
        if (stuckMs >= 1400) { set(sidestep, false); sidestep = sidestep === 'left' ? 'right' : 'left'; stuckMs = 0 }
      } else {
        set('left', false); set('right', false)
      }
      await sleep(100)
    }
  } finally { stop() }
  return { ok: dry(), target: land ? xyz(land) : null, seconds: Math.round((gameClock.now() - t0) / 100) / 10 }
}

export { refuge, refugeBody, closeArcherFirst, tunnelPlugFirst, takeHole, takePillar, leavePillar, placeCreeperBarrier, shoveCloseFoe, dodgeCreeper, runDodgeCreeper, runRefuge, emergencySwimToLand }

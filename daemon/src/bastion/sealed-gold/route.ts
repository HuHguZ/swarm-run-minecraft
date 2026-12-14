'use strict'
// Штрек к золоту бастиона (sealedGold) — план штрека к целям оборота и ход по нему: старт из своего хода или снаружи,
// вход со вскрытием, закапывание, путь ко входу ногами, исполнение плана. Порядок — SG_STEPS в bastion/sealed-gold.ts.
import { log, sleep, xyz, mobs, seesMob, goals, gameClock, angerSet, Vec3 } from '../take-gold-block'
import { walkUnlessBrute } from '../booth-trade'
import { burrow, sealBody, hunker, bruteDefense } from '../defense'
import { type SealedRun, type SealTick, type Turn, routeRetryAt } from './state'

// План штрека: вслепую — мир по шаблону гипотез (видимое — как есть, скрытое — символ куска), иначе — живой мир.
function planView (bot, st) {
  if (!(require('../../nether-cover') as typeof import('../../nether-cover')).blind()) return (require('../../sealed') as typeof import('../../sealed')).worldView(bot, st.sealedState)
  const TV: typeof import('../template-view') = require('../template-view')
  return TV.templateView(bot, TV.piecesOf(st), st.sealedState)
}

// Столб под ногами (видимые клетки: блок, вокруг — воздух с четырёх сторон) — копать вниз по одному, пока под ногами столб и ниже
// не лава; до 16 блоков. true — спустились хоть на блок.
async function downPillar (bot, ctl) {
  const SL: typeof import('../../sealed') = require('../../sealed')
  const eyes: typeof import('../../perception/eyes') = require('../../perception/eyes')
  const air = p => { const b = eyes.seesNow(bot, p) ? bot.blockAt(p, false) : null; return !!b && SL.classOf(b) === SL.AIR }
  const pillar = f => {
    const u = f.offset(0, -1, 0); const b = bot.blockAt(u, false)
    if (!b || b.boundingBox !== 'block' || !bot.entity.onGround) return false
    const lava = bot.blockAt(u.offset(0, -1, 0), false)
    if (!lava || /lava|fire/.test(lava.name)) return false
    return [[1, 0], [-1, 0], [0, 1], [0, -1]].every(([dx, dz]) => air(u.offset(dx, 0, dz)))
  }
  let n = 0
  for (; n < 16 && !ctl.aborted; n++) {
    const f = SL.bodyCells(bot)[0]
    if (!pillar(f)) break
    const y0 = bot.entity.position.y
    if (await SL.digCell(bot, f.offset(0, -1, 0)) !== 'ok') break
    for (let k = 0; k < 20 && bot.entity.position.y > y0 - 0.9; k++) await sleep(50)
    if (bot.entity.position.y > y0 - 0.9) break
  }
  if (n) log('штрек: вниз по столбу', { blocks: n, at: xyz(bot.entity.position.floored()) })
  return n > 0
}

// Repeating a physical failure is no new evidence. Defer only goals reached by this plan.
export function noteRouteStop (sg: SealedRun, tk: SealTick, r: any, ex: any, from: any, at: any, targets?: string[]) {
  if (process.env.ND_SEALED_OPENING_MEMORY !== '1') return
  const { S, st, ctl } = sg
  if (ex.ok || ctl.aborted || from.x !== at.x || from.y !== at.y || from.z !== at.z || at.dug > from.dug) {
    S.openingRetry = null
    return
  }
  const end = r.path.length ? r.path[r.path.length - 1].to : r.start
  const reached = (targets || tk.tgGoals.filter(q => q.g(end.x, end.y, end.z)).map(q => q.t.k)).slice().sort()
  const cell = p => [p.x, p.y, p.z]
  const key = JSON.stringify([cell(r.start), r.path.map(m => [m.kind, cell(m.to), m.clear.map(cell)]), ex.why, reached])
  const count = S.openingRetry?.key === key ? S.openingRetry.count + 1 : 1
  S.openingRetry = { key, count }
  if (count < 3 || !reached.length) return
  // Finite deferral also survives another RPC; ND_NE_RECOVER's Infinity is RPC-local.
  const until = gameClock.now() + 10 * 60000
  const skipped = S.openingSkips || (S.openingSkips = new Map())
  for (const [k, t] of skipped) if (t <= gameClock.now()) skipped.delete(k)
  for (const k of reached) { st.skip.set(k, until); skipped.set(k, until) }
  log('штрек: повтор стопа — цель отложена', { count, why: ex.why, targets: reached, seconds: 600 })
}

// ND_BASTION_HYP_FOCUS + W191 (w190-l25 s4@33.3м: в Treasure-бастионе на y=33 штрек вскрыл ров лавы у (55,33,31)):
// держим нижний край штрека на y>=35 (над лавовым рвом y=31..33), опускаясь ниже только если сами цели/старт уже ниже!
const lowY = ys => {
  if (process.env.ND_BASTION_HYP_FOCUS === '0') return 5
  const mn = Math.min(...ys)
  if (mn >= 35) return 35
  if (mn >= 34) return 34
  return mn >= 33 ? 33 : 5
}

export async function sgRoute (sg: SealedRun, tk: SealTick): Promise<Turn> {
  const { bot, session, ctl, st, S, SL } = sg
  const view = planView(bot, st)
  S.view = S.honest ? view : null
  // S1f: клетка ног — с поправкой на песок душ (высота 0.875: на нём floored() — клетка самого песка). План от floored() начинался
  // внутри пола: «не шагнул vdown/up … (я …,N.88,…) пол soul_sand» — 50 из 61 остановок штрека во вслепую сериях S1e/S1f, заход с 0
  // золота при верном шаблоне. ND_SOUL_FEET=0 — прежнее.
  const feet = () => process.env.ND_SOUL_FEET === '0' ? bot.entity.position.floored() : SL.bodyCells(bot)[0]
  tk.feet = feet
  const me = feet()
  let starts
  // W17-1b + W21 + W175 + W192 (w174-l3 s4@70м; w191-l25 s1@21.5м: вслепую бот пошёл 20 бл. по открытому двору
  // (-93,40,16 → -104,56,3) и погиб от Piglin Brute!): при st.goldless или при бруте рядом/в памяти планируем
  // закрытый штрек СТРОГО от текущей клетки me (без открытого подхода), а иначе вслепую ограничиваем открытый
  // подход <=10 бл. по XZ и <=4 бл. по Y!
  const bruteMemoryNear = (() => {
    try {
      const bm: typeof import('../../brute-memory') = require('../../brute-memory')
      return bm.riskNear(bot, me).count > 0
    } catch { return false }
  })()
  const bruteNearEntrance = mobs(bot, 'piglin_brute', 24).length > 0 || bruteMemoryNear
  const inTunnel = (S.own.has(SL.keyV(me)) && !S.exposed) || (S.walkFails || 0) >= 1 || !!st.goldless || (S.honest && !!st.sealed && bruteNearEntrance)
  if (inTunnel) starts = [{ x: me.x, y: me.y, z: me.z, g: 0 }]
  else {
    // Из открытого: клетки заливки; у брута и хоглина (10 блоков) — дороже.
    const danger = [...mobs(bot, 'piglin_brute', 40), ...mobs(bot, 'hoglin', 40)].map((e : any) => e.position)
    starts = []
    let startView: Pick<typeof view, 'cls'> = view
    if (S.honest && process.env.ND_BASTION_OBSERVED_ENTRY === '1') {
      const eyes: typeof import('../../perception/eyes') = require('../../perception/eyes')
      const known = new Map<string, number>()
      startView = { cls: (x, y, z) => {
        const k = SL.key(x, y, z)
        if (!known.has(k)) {
          const p = new Vec3(x, y, z)
          known.set(k, eyes.seesNow(bot, p) ? SL.classOf(bot.blockAt(p, false)) : SL.UNKNOWN)
        }
        return known.get(k)!
      } }
    }
    // W196 (w195-l25 s1: 2 сундука, 0 золотых блоков после сужения W192 до радиуса 10 / |dy|<=4):
    // защита от брута (<=24 бл.) остаётся жёсткой (inTunnel = true выше), а без брута расширяем радиус входа
    // до 18 бл. и коридор высоты до |dy|<=8, чтобы sealedGold дотягивался до стен золотой комнаты!
    const openEntryRadius = S.honest && st.sealed ? 18 : 28
    for (const n of SL.reachCells(startView, process.env.ND_SOUL_FEET === '0' ? bot.entity.position : me, { radius: openEntryRadius, maxNodes: 5000 })) {
      if (S.honest && st.sealed && Math.abs(n.y - me.y) > 8) continue
      if (S.badStarts && S.badStarts.has(SL.key(n.x, n.y, n.z))) continue
      let g = n.d * 4
      for (const d of danger) { const dd = d.distanceTo(new Vec3(n.x, n.y, n.z)); if (dd < 10) g += (10 - dd) * 4 }
      starts.push({ x: n.x, y: n.y, z: n.z, g })
    }
    if (!starts.some(s => s.x === me.x && s.y === me.y && s.z === me.z)) {
      starts.push({ x: me.x, y: me.y, z: me.z, g: S.own.has(SL.keyV(me)) ? 0 : 4 })
    }
  }
  tk.tgGoals = tk.tg.map(t => ({ t, rank: process.env.ND_BASTION_GOLD_EVIDENCE === '1' ? (t.rank || 0) : tk.minRank, g: SL.adjacentGoal(t.pos, view.cls), h: SL.manhattan(t.pos) }))
  if (!st.predAll) st.predAll = [...st.pred.values()].map(v => ({ rank: v.rank || 0, pos: v.pos.clone() }))
  const xs = [...starts.map(s => s.x), ...tk.tg.map(t => t.pos.x)]
  const ys = [...starts.map(s => s.y), ...tk.tg.map(t => t.pos.y)]
  const zs = [...starts.map(s => s.z), ...tk.tg.map(t => t.pos.z)]
  const box = { x0: Math.min(...xs) - 14, x1: Math.max(...xs) + 14, y0: Math.max(lowY(ys), Math.min(...ys) - 8), y1: Math.min(120, Math.max(...ys) + 12), z0: Math.min(...zs) - 14, z1: Math.max(...zs) + 14 }
  const minTargetY = tk.tg.length ? Math.min(...tk.tg.map((t: any) => t.pos.y)) : me.y
  const makeGoalFn = (goalsArr: any[]) => (x: number, y: number, z: number) => {
    for (let i = 0; i < goalsArr.length; i++) if (goalsArr[i].g(x, y, z)) return true
    return false
  }
  const makeHFn = (goalsArr: any[]) => (x: number, y: number, z: number) => {
    let best = Infinity
    for (let i = 0; i < goalsArr.length; i++) {
      const d = goalsArr[i].h(x, y, z)
      if (d < best) best = d
    }
    return best
  }
  const t0 = gameClock.wall.now()
  const planO = {
    cls: (x, y, z) => {
      const k = SL.key(x, y, z)
      // W41 (w40-l2-bastion s1/s2/s4): S.badFloors (SL.AIR) ДО S.badDigs (SL.HARD)! Иначе клетка, попавшая в оба множества,
      // возвращала SL.HARD (твёрдый пол и не воздух!) и вызывала повтор «пол хода X ненадёжен» ×4 и «вскрою чужой воздух» ×2.
      if (S.badFloors?.has(k)) return SL.AIR
      if (S.badDigs?.has(k)) return SL.HARD
      return view.cls(x, y, z)
    },
    dig: view.dig, own: S.own, starts, box, maxNodes: inTunnel ? 4000 : 8000, maxMs: 250,
    goal: makeGoalFn(tk.tgGoals),
    h: makeHFn(tk.tgGoals),
    targets: new Set(tk.tg.filter((t : any) => !t.chest).map(t => t.k)), vup: SL.fillerCount(bot) >= 6, vdown: !S.honest
  }
  let r = S.forceBreach ? { ok: false, nodes: 0, why: { foreign: 1 } } as any : await SL.plan(planO)
  if (!r.ok && r.timedOut && tk.tgGoals.length > 12) {
    // W29 (w28-l25-ne-run s1: 71 цель в плане на ΔY=35 срывала план по timedOut и банила ВСЕ 71 цель на 10 мин):
    // сначала быстро планируем к 12 ближайшим целям без бана остальных (в пределах maxMs <= 250 по W8-1b).
    const nearGoals = tk.tgGoals.slice().sort((a, b) => a.h(me.x, me.y, me.z) - b.h(me.x, me.y, me.z)).slice(0, 12)
    const rNear = await SL.plan({ ...planO, goal: makeGoalFn(nearGoals), h: makeHFn(nearGoals), maxMs: 250 })
    if (rNear.ok) r = rNear
  }
  // Price the approach per remaining predicted block in a compact known cluster.
  // Keep the existing path if the alternative is dearer or physically impossible.
  if (process.env.ND_BASTION_FIRST_GOLD === '1' && S.honest && r.ok) {
    const endpoint = r.path.length ? r.path[r.path.length - 1].to : r.start
    const current = tk.tgGoals.find(q => q.g(endpoint.x, endpoint.y, endpoint.z))?.t
    const groupKey = t => {
      const v = st.pred.get(t.k), c = v?.wall
      return c ? `${c.piece}|${c.r}|${c.t.x},${c.t.y},${c.t.z}` : t.k
    }
    const amount = t => tk.tg.filter(q => !q.chest && groupKey(q) === groupKey(t))
      .reduce((n, q) => n + (st.pred.get(q.k)?.wall?.p ?? 1), 0)
    const preferred = tk.tg.filter(t => !t.chest && /^(bridge\/bridge_pieces\/bridge|treasure\/entrances\/entrance_0)$/.test(st.pred.get(t.k)?.piece || ''))
    const knownType = st.entryRoute?.start?.type
    if (current && !current.chest && (knownType === 'bridge' || knownType === 'treasure') && preferred.length) {
      const groups = new Map<string, any>()
      for (const t of preferred) if (!groups.has(groupKey(t))) groups.set(groupKey(t), t)
      for (const t of groups.values()) {
        const goals = tk.tgGoals.filter(q => groupKey(q.t) === groupKey(t))
        if (groupKey(current) === groupKey(t)) continue
        const first = await SL.plan({ ...planO,
          goal: (x,y,z) => goals.some(q => q.g(x,y,z)),
          h: (x,y,z) => Math.min(...goals.map(q => q.h(x,y,z))) })
        const price = first.ok ? first.cost / Math.max(1, amount(t)) : Infinity
        const normal = r.cost / Math.max(1, amount(current))
        log('штрек: цена первого золота', { piece: st.pred.get(t.k)?.piece, gold: amount(t), price, normal, ok: first.ok })
        if (price < normal) { r = first; break }
      }
    }
  }
  // Вход из открытой пещеры: первая клетка в толще почти всегда касается воздуха пещеры сбоку (неровная стена), и
  let entryBreach = null
  let entryOpen = null
  // W44 + W46 (w43/w45-l2-bastion s1: после 4–10 блоков золота «вход со вскрытием» → злые пиглины, смерть):
  // проверяем как angerSet (праздных), так и уже разъярённых пиглинов в 18 бл. (mobs('piglin', 18)), чтобы не вскрывать ход раньше 31с!
  if (!r.ok && st.breach && process.env.ND_ANGER_SAFE !== '0' && st.lastBreak && gameClock.now() - st.lastBreak < 30000 && (angerSet(bot, null, false).length || mobs(bot, 'piglin', 18).length)) {
    log('штрек: злость после золота — вскрытие подожду', { s: Math.round((gameClock.now() - st.lastBreak) / 1000), n: angerSet(bot, null, false).length })
    await sealBody(bot, S).catch(() => null)
    while (!ctl.aborted && gameClock.now() - st.lastBreak < 31000) await sleep(500)
  }
  // W60 + W61 (w59-l2-bastion s2@(-6,61,92), w60-l25-ne-run s2@y117): прямой вертикальный подъём к top_wall ДО бокового breach,
  // со строгим потолком y<96 (выше y=96 у treasure золота нет — запрещаем уход на y=117!).
  const earlyAscendTreasure = !r.ok && S.honest && !ctl.aborted && me.y < minTargetY - 4 && me.y < 96 && (st.ascendsSG || 0) < 5 &&
    SL.fillerCount(bot) >= 6 && mobs(bot, 'piglin_brute', 16).length === 0 &&
    gameClock.now() < S.deadline - 20000 &&
    tk.tg.some((t: any) => /^treasure\/(ramparts|entrances)\//.test(st.pred.get(t.k)?.piece || ''))
  if (earlyAscendTreasure) {
    const nearestUp = tk.tg.slice().sort((a, b) => Math.hypot(a.pos.x - me.x, a.pos.z - me.z) - Math.hypot(b.pos.x - me.x, b.pos.z - me.z))[0]
    if (nearestUp) {
      st.ascendsSG = (st.ascendsSG || 0) + 1
      const stepY0 = Math.min(96, minTargetY, me.y + 12)
      const upO0 = {
        ...planO,
        starts: [{ x: me.x, y: me.y, z: me.z, g: 0 }],
        goal: (_x: number, y: number, _z: number) => y >= stepY0,
        h: (x: number, y: number, z: number) => Math.max(0, stepY0 - y) * 2 + Math.abs(x - nearestUp.pos.x) * 0.25 + Math.abs(z - nearestUp.pos.z) * 0.25,
        vup: true
      }
      let rUp0: any = await SL.plan(upO0)
      if (!rUp0.ok && (rUp0.why?.foreign || 0) > 0 && st.breach) {
        const rUp0B: any = await SL.plan({ ...upO0, breachOk: () => true, breachCost: 24 })
        if (rUp0B.ok) { rUp0 = rUp0B; entryBreach = () => true }
      }
      log('штрек: прямой подъём к верхнему золоту (до бокового пробоя)', { n: st.ascendsSG, fromY: me.y, stepY: stepY0, targetY: minTargetY, ok: !!rUp0.ok, nodes: rUp0.nodes, breach: !!entryBreach })
      if (rUp0.ok) { r = rUp0; S.forceBreach = false }
    }
  }
  // W161 (w160-l3 s2@38м: бот увидел сундук chests:1 в 1 ходе от себя, но st.breach=false заблокировал даже безопасное
  // 1-блочное окно к сундуку -> foreign:156, 0 лута): при st.goldless БЕЗ видимых пиглинов (12 бл.) и брутов (14 бл.)
  // разрешаем ТОЛЬКО локальное окно ±1 вокруг видимого сундука/золота (без вскрытия входа и без глобального r3 breachOk!).
  const safeGoldlessTargetBreach = !st.breach && !!st.goldless &&
    mobs(bot, 'piglin_brute', 14).length === 0 &&
    !mobs(bot, 'piglin', 12).some(e => seesMob(bot, e)) &&
    (tk.tg as any).some((t: any) => t.chest || st.gold.has(t.k))
  const safeGoldlessMid = () =>
    !!st.goldless &&
    mobs(bot, 'piglin_brute', 16).length === 0 &&
    mobs(bot, 'hoglin', 12).length === 0 &&
    !mobs(bot, 'piglin', 12).some(e => seesMob(bot, e)) &&
    (bot.health ?? 20) >= 14 &&
    !(st.lastBreak && gameClock.now() - st.lastBreak < 31000 && mobs(bot, 'piglin', 18).length > 0)
  if (!r.ok && (st.breach || safeGoldlessTargetBreach || (S.allowMidBreach && safeGoldlessMid())) && (starts.length || tk.tg.length)) {
    const near = new Set()
    const around = (p, dyLo, dyHi) => { for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) if (Math.abs(dx) + Math.abs(dz) <= 2) for (let dy = dyLo; dy <= dyHi; dy++) near.add(SL.key(p.x + dx, p.y + dy, p.z + dz)) }
    const aroundTight = (p) => { for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) if (Math.abs(dx) + Math.abs(dz) <= 1) for (let dy = -1; dy <= 1; dy++) near.add(SL.key(p.x + dx, p.y + dy, p.z + dz)) }
    // W15-1a: если тело стоит на краю пещеры/алькова/столба (wave14-goal слот 2: nodes=1, why={foreign:13}
    // по всем 57 целям), локальный воздух у тела разрешаем как openOk, чтобы сделать 1–3 шага в твёрдую стену бастиона.
    let localOpen: Set<any> = new Set()
    if (st.breach && (!inTunnel || (r.nodes <= 4 && (r.why?.foreign || 0) > 0))) {
      const pocket = SL.localAir(bot, 4, 96)
      if (pocket && pocket.size) {
        localOpen = pocket
      } else if (r.nodes <= 4 && (r.why?.foreign || 0) > 0) {
        const closeFoe = (Object.values(bot.entities || {}) as any[]).some((e: any) =>
          e && e.position && /^(piglin_brute|hoglin|zoglin|magma_cube)$/.test(e.name || '') && e.position.distanceTo(bot.entity.position) < 10)
        if (!closeFoe) {
          for (let dx = -3; dx <= 3; dx++) for (let dz = -3; dz <= 3; dz++) {
            if (Math.abs(dx) + Math.abs(dz) > 3) continue
            for (let dy = -1; dy <= 2; dy++) {
              const p = me.offset(dx, dy, dz)
              if (view.cls(p.x, p.y, p.z) === SL.AIR) localOpen.add(SL.keyV(p))
            }
          }
        }
      }
    }
    if (st.breach && (!inTunnel || (r.why?.foreign || 0) > 0)) for (const st0 of starts.slice().sort((a, b) => a.g - b.g).slice(0, 300)) around(st0, -1, 3)
    // W73 (w72-l3 s1@35м, s2@70м): сундуки бастиона всегда стоят у воздуха комнаты/коридора — в chestsOnly при отсутствии
    // брута в 14 бл. (и без видимого пиглина в 12 бл. при goldless) разрешаем локальный пробой around(t.pos, -2, 2) у сундука.
    const safeChestBreach = mobs(bot, 'piglin_brute', 14).length === 0 &&
      (!st.goldless || !mobs(bot, 'piglin', 12).some(e => seesMob(bot, e)))
    if (st.breach) {
      for (const t of (tk.tg as any)) if (!t.chest || (st.chestsOnly && safeChestBreach)) around(t.pos, -2, 2)
    } else {
      for (const t of (tk.tg as any)) if (t.chest || st.gold.has(t.k)) aroundTight(t.pos)
    }
    entryBreach = (ck, nk) => near.has(ck) || localOpen.has(nk)
    entryOpen = localOpen.size ? localOpen : null
    // W163 (w162-l2 s2/s4/s1: 24× «новый проём после вскрытия» жгли 240+ взмахов кирки вдоль тонкой стены бастиона):
    // когда S.allowMidBreach поднят после >=3 проёмов в безопасной зоне (золотая броня, нет брута/хоглина, хп>=14, нет злости),
    // передаём живую проверку безопасности midBreachSafe — вскрывает воздух стены, но мгновенно закрывается при появлении угрозы (лава всегда запрещена в sealed.ts).
    const midBreachSafe = () =>
      !st.goldless &&
      (bot.entity?.position?.y ?? 64) > 36 &&
      mobs(bot, 'piglin_brute', 14).length === 0 &&
      mobs(bot, 'hoglin', 10).length === 0 &&
      (bot.health ?? 20) >= 14 &&
      !(st.lastBreak && gameClock.now() - st.lastBreak < 31000 && mobs(bot, 'piglin', 16).length > 0)
    const useMidBreach = !!(S.allowMidBreach && ((st.breach && midBreachSafe()) || safeGoldlessMid()))
    S.allowMidBreach = false
    if (useMidBreach) entryBreach = () => (st.breach ? midBreachSafe() : safeGoldlessMid())
    let r2: any = await SL.plan({ ...planO, ...(entryOpen ? { openOk: entryOpen } : {}), breachOk: (ck, nk) => entryBreach(ck, nk), breachCost: useMidBreach ? 24 : 8 })
    if (!r2.ok && r2.timedOut && tk.tgGoals.length > 8) {
      const nearBreachGoals = tk.tgGoals.slice().sort((a, b) => a.h(me.x, me.y, me.z) - b.h(me.x, me.y, me.z)).slice(0, 6)
      const r2Near = await SL.plan({ ...planO, goal: makeGoalFn(nearBreachGoals), h: makeHFn(nearBreachGoals), ...(entryOpen ? { openOk: entryOpen } : {}), breachOk: (ck, nk) => entryBreach(ck, nk), breachCost: useMidBreach ? 24 : 8, maxMs: 250 })
      if (r2Near.ok) r2 = r2Near
    }
    // W15-1a + W68: если между входом и золотом тонкая 1-блочная стена бастиона касается внутренней пустоты (foreign > 0),
    // разрешаем пробой вдоль маршрута с высокой ценой (24) — но БЕЗ золотой брони (st.goldless) при пиглинах в 16 бл. не вскрываемся наружу!
    const goldlessPiglinGuard = st.goldless && mobs(bot, 'piglin', 16).length > 0
    if (st.breach && !r2.ok && (r2.why?.foreign || 0) > 0 && !goldlessPiglinGuard) {
      entryBreach = () => true
      const r3 = await SL.plan({ ...planO, ...(entryOpen ? { openOk: entryOpen } : {}), breachOk: () => true, breachCost: 24 })
      if (r3.ok) r2 = r3
    }
    log('штрек: вход из открытого со вскрытием', { ok: r2.ok, nodes: r2.nodes, why: r2.ok ? undefined : r2.why, starts: starts.length, openOk: localOpen.size || undefined, from: inTunnel ? 'штрек' : 'снаружи' })
    if (r2.ok) { r = r2; S.forceBreach = false }
    else { entryBreach = null; entryOpen = null; S.forceBreach = false }
  }
  S.plans++
  S.planMs += gameClock.wall.now() - t0
  // ND_BASTION_HYP_FOCUS: тело на столбе (вышка обзора, прерванная тактикой: nbf48-5408 — 20 мин на столбе y73–76 у бастиона,
  // каждый вызов «пути нет» за 1 с) — сперва вниз по своему столбу до земли: столб — клетки 1×1 с воздухом с четырёх сторон.
  if (!r.ok && !inTunnel && process.env.ND_BASTION_HYP_FOCUS !== '0' && await downPillar(bot, ctl)) return 'next'
  // W29 (w28-l25-ne-run s1: бот на Y=64..79 над бастионом с vdown:false и 71 блоком золота на Y=33..54 → 0 золота):
  // если план не нашёл путь вниз и мы сильно выше целей (me.y > minTargetY + 10), безопасно спуститься закрытым штреком
  // ближе к рабочему горизонту бастиона (digDownInPlace + descend с проверкой лавы и закладкой), не баня все 71 цель!
  const distanceToGold = (p: { x: number, y: number, z: number }) => Math.min(...tk.tg.map(t => Math.hypot(t.pos.x - p.x, t.pos.y - p.y, t.pos.z - p.z)))
  const tryDescendToGold = async (whyLabel: string): Promise<boolean> => {
    // После SL.execute начало плана уже позади. Измеряем спуск от текущего пола.
    const me = feet()
    // W48 (w47-l2-bastion s2: на крыше y=79 над 57 блоками золота Treasure на y=35..54 — 3× drop=10 не дотянуло до горизонта золота!):
    // разрешаем до 5 спусков по до 16 блоков (с безопасным полом minY >= 38 над лавой Treasure).
    if (!S.honest || ctl.aborted || me.y <= minTargetY + 10 || (st.descendsSG || 0) >= 5 || gameClock.now() >= S.deadline - 20000) return false
    const nearestT = tk.tg.slice().sort((a, b) => Math.hypot(a.pos.x - me.x, a.pos.z - me.z) - Math.hypot(b.pos.x - me.x, b.pos.z - me.z))[0]
    if (!nearestT) return false
    st.descendsSG = (st.descendsSG || 0) + 1
    const drop = Math.min(16, Math.max(6, Math.floor(me.y - Math.max(38, minTargetY))))
    const NC: typeof import('../../nether-cover') = require('../../nether-cover')
    const br: any = await NC.closedBore(session, ctl, { x: nearestT.pos.x, z: nearestT.pos.z }, {
      deadline: Math.min(S.deadline - 15000, gameClock.now() + 45000),
      // W128/s29: после неудачного спуска боковой обход увёл на 19 шагов от цели.
      // Если план есть, пробуем только спуск и закладку, затем штатный пробой проёма.
      maxSteps: r.ok ? 0 : 18,
      descendFirst: drop,
      minY: Math.max(38, minTargetY - 2),
      own: S.own
    }).catch((e: any) => ({ ok: false, why: e?.message }))
    S.dug += br?.dug || 0; S.moves += (br?.moved || 0) + (br?.down || 0); S.fills += br?.placed || 0
    S.exposed = SL.exposure(bot, S.own).length > 0
    S.view?.forget?.()
    const at = feet()
    const dropped = me.y - at.y
    const progress = !ctl.aborted && !br?.danger && at.y >= Math.max(38, minTargetY - 2) &&
      (dropped > 0 || (!r.ok && distanceToGold(at) < distanceToGold(me)))
    log('штрек: спуск к горизонту золота', { why: whyLabel, n: st.descendsSG, drop, dropped, down: br?.down || 0, moved: br?.moved || 0, downWhy: br?.downWhy, progress, at: xyz(at) })
    return progress
  }
  if (!r.ok && await tryDescendToGold('план вниз не нашёлся')) return 'next'
  // W50 + W52 (w51-l2-bastion s1@6.3м: tryAscendToGold погнал hoglin_stable на y=73 прямо к Piglin Brute!):
  // ступенчатый подъём вверх разрешён СТРОГО к верхнему сухому золоту treasure (ramparts/entrances) и без брута в 16 бл.!
  const tryAscendToGold = async (): Promise<boolean> => {
    const isDryTreasureBatch = tk.tg.some((t: any) => /^treasure\/(ramparts|entrances)\//.test(st.pred.get(t.k)?.piece || ''))
    if (!S.honest || !isDryTreasureBatch || ctl.aborted || me.y >= Math.min(96, minTargetY - 4) || (st.ascendsSG || 0) >= 5 ||
        gameClock.now() >= S.deadline - 20000 || SL.fillerCount(bot) < 6 || mobs(bot, 'piglin_brute', 16).length > 0) return false
    const nearestT = tk.tg.slice().sort((a, b) => Math.hypot(a.pos.x - me.x, a.pos.z - me.z) - Math.hypot(b.pos.x - me.x, b.pos.z - me.z))[0]
    if (!nearestT) return false
    st.ascendsSG = (st.ascendsSG || 0) + 1
    const stepY = Math.min(96, minTargetY, me.y + 12)
    // W57 (w56-l2-bastion s2: на (12,60,142) upO наследовал 50+ внешних starts, выбирал недостижимый уступ y=72 →
    // 688с в «ко входу: пути нет»!): стартуем подъём СТРОГО из текущей клетки me, без пешего walkUnlessBrute!
    const upO = {
      ...planO,
      starts: [{ x: me.x, y: me.y, z: me.z, g: 0 }],
      goal: (_x: number, y: number, _z: number) => y >= stepY,
      h: (x: number, y: number, z: number) => Math.max(0, stepY - y) * 2 + Math.abs(x - nearestT.pos.x) * 0.25 + Math.abs(z - nearestT.pos.z) * 0.25,
      vup: true
    }
    let rUp: any = await SL.plan(upO)
    if (!rUp.ok && (rUp.why?.foreign || 0) > 0 && st.breach) {
      const rUpB: any = await SL.plan({ ...upO, breachOk: () => true, breachCost: 24 })
      // W54 (w53-l2-bastion s2@y76: rUpB находил путь подъёма в тонкой стене treasure с breachOk, но entryBreach оставался null,
      // поэтому SL.execute тут же рвал каждый шаг «вскрою чужой воздух» на y=75..77 в 9 бл. от 12 блоков золота top_wall!):
      if (rUpB.ok) { rUp = rUpB; entryBreach = () => true }
    }
    log('штрек: подъём к верхнему золоту', { n: st.ascendsSG, fromY: me.y, stepY, targetY: minTargetY, ok: !!rUp.ok, nodes: rUp.nodes, breach: !!entryBreach })
    if (rUp.ok) { r = rUp; return true }
    return false
  }
  if (!r.ok) await tryAscendToGold()
  // Снаружи пути нет (все входы касаются чужого воздуха) — закопаться и планировать из своего кармана.
  if (!r.ok && !inTunnel && (st.burrowsSG || 0) < 2 && process.env.ND_BURROW !== '0') {
    st.burrowsSG = (st.burrowsSG || 0) + 1
    const bw = await burrow(session, ctl, st, 'штрек к золоту снаружи не начался')
    if (bw.ok) { S.exposed = SL.exposure(bot, S.own).length > 0; return 'next' }
    log('закопаться не вышло', { why: bw.why })
  }
  if (!r.ok) {
    log('штрек: пути нет', { targets: tk.tg.length, rank: tk.minRank, nodes: r.nodes, why: r.why, from: inTunnel ? 'штрек' : 'снаружи', ms: gameClock.wall.now() - t0 })
    // W52 (treasure s2: один лавовый водопад mid_wall на y=72 банил ВСЕ 16 сухих блоков золота на 10 мин разом!):
    // в честном RSG при > 4 целях откладываем только 4 ближайшие заблокированные цели на 2 мин, оставляя остальные кластеры (top_wall/entrance_0) в работе!
    const skipBatch = S.honest && tk.tg.length > 4
      ? tk.tg.slice().sort((a, b) => Math.hypot(a.pos.x - me.x, a.pos.y - me.y, a.pos.z - me.z) - Math.hypot(b.pos.x - me.x, b.pos.y - me.y, b.pos.z - me.z)).slice(0, 4)
      : tk.tg
    const skipMs = S.honest && tk.tg.length > 4 ? 120000 : 10 * 60000
    for (const t of skipBatch) st.skip.set(t.k, routeRetryAt(skipMs))
    if (++sg.noPlan >= 3) return 'stop'
    return 'next'
  }
  log('штрек: план', { from: r.start, moves: r.path.length, dig: r.path.reduce((n, m) => n + m.clear.length, 0), cost: Math.round(r.cost), nodes: r.nodes, ms: gameClock.wall.now() - t0 })
  // Без золотой брони ко входу по открытому не идти (пиглины видят — бьют): закопаться здесь и планировать из своего кармана.
  if (!inTunnel && st.goldless && !(me.x === r.start.x && me.y === r.start.y && me.z === r.start.z)) {
    if ((st.burrowsSG || 0) < 2 && process.env.ND_BURROW !== '0') {
      st.burrowsSG = (st.burrowsSG || 0) + 1
      const bw = await burrow(session, ctl, st, 'без золотой брони ко входу штрека по открытому не иду')
      if (bw.ok) { S.exposed = SL.exposure(bot, S.own).length > 0; return 'next' }
      log('закопаться не вышло', { why: bw.why })
    }
    // W160: никогда не проваливаться в пеший открытый walkUnlessBrute внутри бастиона без золотой брони!
    S.fails.push('без золотой брони ко входу по открытому не иду')
    return 'stop'
  }
  // Вход из открытого — сперва дойти ногами (без копки) до клетки входа.
  if (!inTunnel && !(me.x === r.start.x && me.y === r.start.y && me.z === r.start.z)) {
    // W192 + W196 + W201: согласуем порог открытого входа с openEntryRadius (<=18 бл., |ΔY|<=8 без брута), иначе валидный вход 11..18 бл. отклонялся в walkFails!
    if (S.honest && st.sealed && (Math.hypot(r.start.x - me.x, r.start.z - me.z) > 18 || Math.abs(r.start.y - me.y) > 8 || mobs(bot, 'piglin_brute', 24).length > 0)) {
      for (const v of [me, me.offset(0, 1, 0)]) S.own.add(SL.keyV(v))
      S.walkFails = (S.walkFails || 0) + 1
      return 'next'
    }
    S.walks++
    // Пол Ада для pathfinder (worlds: не ниже min(40, где стоишь)) — опустить до входа, иначе «пустой путь».
    const floor0 = bot._ndNetherFloor
    bot._ndNetherFloor = Math.min(floor0 ?? 40, r.start.y - 2)
    let w
    try { w = await walkUnlessBrute(session, ctl, new goals.GoalBlock(r.start.x, r.start.y, r.start.z), 30000, { dig: false }) } finally { bot._ndNetherFloor = floor0 }
    const f = feet()
    if (!(f.x === r.start.x && f.y === r.start.y && f.z === r.start.z)) {
      // Этот вход ногами не взять — в следующих планах его нет (sealed booth-1: 15 раз «пустой путь» к одной клетке).
      (S.badStarts || (S.badStarts = new Set())).add(SL.key(r.start.x, r.start.y, r.start.z))
      S.fails.push(`ко входу: ${(w && w.error) || 'не дошёл'}`); if (S.fails.length > 14) return 'stop'
      // Пешком не выйти ни к одной клетке входа (тело в яме после спуска со столба, у злых пиглинов
      S.walkFails = (S.walkFails || 0) + 1
      if (S.walkFails >= 2) { for (const v of [f, f.offset(0, 1, 0)]) S.own.add(SL.keyV(v)); S.exposed = true }
      return 'next'
    }
    S.exposed = true
  }
  // W16-1a: перед запуском SL.execute из открытого воздуха (from: «снаружи» / entryOpen) проверить видимых
  // hoglin/zoglin/piglin_brute в <= 12 бл. — иначе моб загрызает на шаге 0 (wave15-goal слот 2 на (24,37,41)).
  if ((!inTunnel || entryOpen) && !ctl.aborted) {
    const recentBreakAnger = process.env.ND_ANGER_SAFE !== '0' && !!st.lastBreak && gameClock.now() - st.lastBreak < 31000
    const closeThreat = (() => {
      try {
        const eyesMod: typeof import('../../perception/eyes') = require('../../perception/eyes')
        return eyesMod.entities(bot, { radius: 14, rememberMs: 0, hearMs: 0 })
          .find(e => e.seen && e.dist != null && e.dist <= 12 &&
            (/^(hoglin|zoglin|piglin_brute)$/.test(e.name) ||
              (e.name === 'piglin' && (recentBreakAnger || !!(bot.entities?.[e.id] && (require('../take-gold-block') as typeof import('../take-gold-block')).aggressive(bot, bot.entities[e.id])))))) || null
      } catch {
        const m = [...mobs(bot, 'hoglin', 12), ...mobs(bot, 'zoglin', 12), ...mobs(bot, 'piglin_brute', 12),
          ...(recentBreakAnger ? mobs(bot, 'piglin', 12) : [])][0]
        return m ? { id: m.id, name: m.name, dist: m.position.distanceTo(bot.entity.position) } : null
      }
    })()
    if (closeThreat) {
      log('штрек: угроза у входа — закрываюсь до старта SL.execute', { who: closeThreat.name, dist: Math.round((closeThreat.dist || 0) * 10) / 10, at: xyz(bot.entity.position) })
      const ent = (closeThreat.id != null && bot.entities?.[closeThreat.id]) || null
      const hunkered = await hunker(session, ctl, st, `вход у ${closeThreat.name}`, ent).catch(() => false)
      if (!hunkered && !ctl.aborted) await sealBody(bot, S).catch(() => null)
      S.exposed = SL.exposure(bot, S.own).length > 0
      S.entryThreats = (S.entryThreats || 0) + 1
      if (S.entryThreats >= 3) return 'stop'
      return 'next'
    }
    S.entryThreats = 0
  }
  if (!inTunnel) S.entry = { x: r.start.x, y: r.start.y, z: r.start.z }
  // W59 (w58-l2-bastion s2@(-5,91,148): на тонкой треснутой стене treasure/ramparts/top_wall y=86..93
  // первый план r.ok шёл без entryBreach и 3× рвался «вскрою чужой воздух», занося проход к 12 блокам золота в S.badDigs!):
  // наверху сухой стены Treasure (y>=78) без брутов в 16 бл. и без свежей злости пиглинов разрешаем пробой воздуха в <=4 бл. от золота ramparts.
  const recentAngerTopWall = !!(st.lastBreak && gameClock.now() - st.lastBreak < 31000 && mobs(bot, 'piglin', 18).length > 0)
  const topWallGold = !entryBreach && st.breach && S.honest && me.y >= 78 && !recentAngerTopWall && mobs(bot, 'piglin_brute', 16).length === 0
    ? tk.tg.filter((t: any) => !t.chest && /^treasure\/ramparts\//.test(st.pred.get(t.k)?.piece || ''))
    : []
  if (topWallGold.length > 0) {
    const topWallNear = new Set<string>()
    for (const t of topWallGold) {
      for (let dx = -4; dx <= 4; dx++) for (let dz = -4; dz <= 4; dz++) {
        if (Math.abs(dx) + Math.abs(dz) > 5) continue
        for (let dy = -3; dy <= 3; dy++) topWallNear.add(SL.key(t.pos.x + dx, t.pos.y + dy, t.pos.z + dz))
      }
    }
    entryBreach = (ck: string, nk: string) => topWallNear.has(ck) || topWallNear.has(nk)
  } else if (!entryBreach && mobs(bot, 'piglin_brute', 14).length === 0 && (!st.goldless || !mobs(bot, 'piglin', 12).some(e => seesMob(bot, e)))) {
    // W161 (w160-l3 s2@38м: план в 1 ход к видимому сундуку рвался «новый проём после вскрытия» без entryBreach):
    // допускаем 1-блочное окно непосредственно у видимого сундука, когда нет брутов/видимых пиглинов.
    const visibleChests = (tk.tg as any).filter((t: any) => t.chest)
    if (visibleChests.length > 0) {
      const chestNear = new Set<string>()
      for (const t of visibleChests) {
        for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
          if (Math.abs(dx) + Math.abs(dz) > 1) continue
          for (let dy = -1; dy <= 1; dy++) chestNear.add(SL.key(t.pos.x + dx, t.pos.y + dy, t.pos.z + dz))
        }
      }
      entryBreach = (ck: string, nk: string) => chestNear.has(ck) || chestNear.has(nk)
    }
  }
  const prevBreach = S.breachOk
  const prevOpenOk = S.openOk
  if (entryBreach) S.breachOk = (k, nk) => entryBreach(k, nk) || !!(prevBreach && prevBreach(k, nk))
  if (entryOpen) S.openOk = new Set([...(prevOpenOk || []), ...entryOpen])
  const before = process.env.ND_SEALED_OPENING_MEMORY === '1' ? { ...feet(), dug: S.dug } : null
  const end = r.path.length ? r.path[r.path.length - 1].to : r.start
  // adjacentGoal can read the view: execute may change it while revealing a hole.
  // W37: always compute openingTargets (even without ND_SEALED_OPENING_MEMORY) so bubbleStalled skips only the stuck endpoint(s).
  const openingTargets = tk.tgGoals.filter(q => q.g(end.x, end.y, end.z)).map(q => q.t.k)
  let ex
  try { ex = await SL.execute(session, ctl, r.path, S) } finally {
    if (entryBreach) S.breachOk = prevBreach
    if (entryOpen) S.openOk = prevOpenOk
  }
  if (ex.ok || (ex.done || 0) > 0) S.walkFails = 0
  if (ex.ok) { S.openBreachStops = 0; S.openBreachBestDist = Infinity }
  if (before) noteRouteStop(sg, tk, r, ex, before, { ...feet(), dug: S.dug }, openingTargets)
  if (!ex.ok) {
    // ND_BASTION_HYP_FOCUS: стоп о впервые увиденный воздух (пещера Ада у стены, ход бастиона) — новое знание для следующего плана,
    // а не провал; ограничиваем ≤ 12 стопов всего и ≤ 4 в одном 4-блочном кармане без приближения ≥ 4 бл. к цели
    // (wave7-ab слот 1: 142× «новый проём» в кармане (12..15,73..76,51..58) по 2.17 с на план → 13.9 TPS).
    const cell = /^(вскрою )?чужой воздух (-?\d+,-?\d+,-?\d+)|^новый проём после вскрытия у (-?\d+,-?\d+,-?\d+)/.exec(ex.why || '')
    const atNow = bot.entity.position.floored()
    const fresh = process.env.ND_BASTION_HYP_FOCUS !== '0' && cell && !(S.stopCells ||= new Set()).has(cell[2] || cell[3]) && (S.infoStops || 0) < 24
    let bubbleStalled = false
    if (fresh) {
      S.stopCells.add(cell[2] || cell[3])
      S.infoStops = (S.infoStops || 0) + 1
      const distNow = distanceToGold(atNow)
      const b = S.infoBubble
      if (b && Math.hypot(atNow.x - b.x, atNow.y - b.y, atNow.z - b.z) <= 4 && b.bestDist - distNow < 4) {
        b.count++
        if (b.count >= 4) bubbleStalled = true
      } else {
        S.infoBubble = { x: atNow.x, y: atNow.y, z: atNow.z, bestDist: Math.min(b ? b.bestDist : Infinity, distNow), count: 1 }
      }
    } else {
      S.fails.push(ex.why)
      // W182 (w181-l25 s4@20.2м: копка 48,36,29: left:server interrupted → брут в упор): при обрыве копки
      // сразу проверяем видимого брута (<=8 бл.) или падение хп (<16) и мгновенно ставим bruteDefense/hunker!
      if (!ctl.aborted && /server interrupted|прервано/i.test(String(ex.why || ''))) {
        S.exposed = SL.exposure(bot, S.own).length > 0
        if (mobs(bot, 'piglin_brute', 8).some(e => seesMob(bot, e))) {
          await bruteDefense(session, ctl, st).catch(() => false)
        } else if ((bot.health ?? 20) < 16 || S.exposed) {
          await hunker(session, ctl, st, 'обрыв копки под угрозой — закрываюсь').catch(() => false)
        }
      }
      // W31 + W37 (w36-l25-ne-run s4@53..60m: 3× «золото по шаблону осталось (32/89)» с 0 золота из-за повтора одной и той же
      // клетки «жидкость после вскрытия» / «новый проём после вскрытия» / «пол хода X ненадёжен» → 15× S.fails / бан всех 89 целей!):
      // сразу заносим заблокированную клетку в S.badDigs / S.badFloors и сбрасываем кэш view, чтобы A* обошёл её к остальному золоту.
      const digFail = /^копка (-?\d+,-?\d+,-?\d+):\s*(.+)/.exec(ex.why || '')
      if (digFail && !/^no-pick:/.test(digFail[2])) {
        const dk = digFail[1]
        const counts = (S.badDigCounts ||= new Map())
        const cnt = (counts.get(dk) || 0) + 1
        counts.set(dk, cnt)
        if (cnt >= 2 || /^(hard|guard|tool):/.test(digFail[2])) {
          ;(S.badDigs ||= new Set()).add(dk)
          S.view?.forget?.()
          log('штрек: клетка копки исключена из плана', { cell: dk, why: digFail[2], count: cnt })
        }
      }
      const hazardCell = /жидкость после вскрытия у (-?\d+,-?\d+,-?\d+)/.exec(ex.why || '')
      if (hazardCell) {
        ;(S.badDigs ||= new Set()).add(hazardCell[1])
        S.view?.forget?.()
        log('штрек: опасная клетка вскрытия исключена из плана', { cell: hazardCell[1], why: ex.why })
      }
      // W40 (w39-l25-ne-run slot-3 seq 24: 15× «жидкость у -80,70,13» → выход с blocks:0):
      // до-копочная проверка жидкости («жидкость у X,Y,Z») раньше не попадала в hazardCell! Исключаем и саму клетку, и соседние копаемые ck.
      const preLiquidCell = /^жидкость у (-?\d+,-?\d+,-?\d+)/.exec(ex.why || '')
      if (preLiquidCell) {
        ;(S.badDigs ||= new Set()).add(preLiquidCell[1])
        const [lx, ly, lz] = preLiquidCell[1].split(',').map(Number)
        const stepMvL = r.path[ex.done ?? 0]
        if (stepMvL && Array.isArray(stepMvL.clear)) {
          for (const c of stepMvL.clear) {
            const cx = Array.isArray(c) ? c[0] : c.x
            const cy = Array.isArray(c) ? c[1] : c.y
            const cz = Array.isArray(c) ? c[2] : c.z
            if (Math.abs(cx - lx) + Math.abs(cy - ly) + Math.abs(cz - lz) <= 1) {
              const ck = SL.key(cx, cy, cz)
              ;(S.badDigs ||= new Set()).add(ck)
              const blk = bot.blockAt(new Vec3(cx, cy, cz), false)
              if (blk && blk.boundingBox === 'block') S.own.delete(ck)
            }
          }
        }
        S.view?.forget?.()
        log('штрек: клетка у жидкости исключена из плана', { cell: preLiquidCell[1], why: ex.why })
      }
      const badFloorCell = /пол хода (-?\d+,-?\d+,-?\d+) ненадёжен/.exec(ex.why || '')
      if (badFloorCell) {
        ;(S.badFloors ||= new Set()).add(badFloorCell[1])
        S.badDigs?.delete(badFloorCell[1])
        S.view?.forget?.()
        S.badFloorStops = (S.badFloorStops || 0) + 1
        log('штрек: ненадёжный пол исключён из плана', { cell: badFloorCell[1], stops: S.badFloorStops })
        // W168 (w167-l3 s1@34..37м, hoglin_stable 56 золота): стоя на тонком мосту y=65 над горизонтом золота (y=34..55),
        // повторные «пол хода ненадёжен» сжигали все 14 попыток без спуска. После 2 стопов спускаемся в толщу к золоту,
        // а на горизонте золота после 3 стопов в золотой броне без угрозы — разрешаем безопасный обход со вскрытием.
        if (S.badFloorStops >= 2 && atNow.y > minTargetY + 8 && await tryDescendToGold('ненадёжный пол на верхнем горизонте')) {
          S.badFloorStops = 0
          return 'next'
        }
        const safeGoldlessFloor = !!st.goldless && !ctl.aborted &&
          (S.openBreachPromos || 0) < 4 &&
          mobs(bot, 'piglin_brute', 16).length === 0 &&
          mobs(bot, 'hoglin', 12).length === 0 &&
          !mobs(bot, 'piglin', 12).some(e => seesMob(bot, e)) &&
          (bot.health ?? 20) >= 14 &&
          !(st.lastBreak && gameClock.now() - st.lastBreak < 31000 && mobs(bot, 'piglin', 18).length > 0)
        const safeFloorBreach = (st.breach && !st.goldless && !ctl.aborted &&
          (S.openBreachPromos || 0) < 12 &&
          mobs(bot, 'piglin_brute', 16).length === 0 &&
          mobs(bot, 'hoglin', 12).length === 0 &&
          (bot.health ?? 20) >= 14 &&
          !(st.lastBreak && gameClock.now() - st.lastBreak < 31000 && mobs(bot, 'piglin', 18).length > 0)) || safeGoldlessFloor
        // W174 + W197 (w196-l2 s2 treasure 0/26 & l25 s1): пороги 3/2 (совместимость W163-2/W169-3), лимит промоций 12,
        // без засорения S.fails промотированными стопами!
        const floorNeed = (S.openBreachPromos || 0) > 0 ? 2 : 3
        if (S.badFloorStops >= floorNeed && safeFloorBreach) {
          S.openBreachPromos = (S.openBreachPromos || 0) + 1
          S.badFloorStops = 0
          S.forceBreach = true
          S.allowMidBreach = true
          if (S.fails.length > 0) S.fails.pop()
          log('штрек: серия ненадёжных полов — переключаюсь на безопасный обход со вскрытием', { promos: S.openBreachPromos, at: xyz(atNow) })
          return 'next'
        }
      }
    }
    // W38 + W39 + W40 + W41 (w38/w39/w40 s1/s2/s4):
    // заносим проём nk в S.badFloors (и убираем nk из S.badDigs!), копаемую ck в S.badDigs (если не в badFloors), и убираем твёрдые 6-соседи nk из S.own.
    const foreignAirCell = /^(?:вскрою )?чужой воздух (-?\d+,-?\d+,-?\d+)/.exec(ex.why || '')
    if (foreignAirCell) {
      ;(S.badFloors ||= new Set()).add(foreignAirCell[1])
      S.badDigs?.delete(foreignAirCell[1])
      S.own.delete(foreignAirCell[1])
      const [nx, ny, nz] = foreignAirCell[1].split(',').map(Number)
      const stepMv = r.path[ex.done ?? 0]
      if (stepMv && Array.isArray(stepMv.clear)) {
        for (const c of stepMv.clear) {
          const cx = Array.isArray(c) ? c[0] : c.x
          const cy = Array.isArray(c) ? c[1] : c.y
          const cz = Array.isArray(c) ? c[2] : c.z
          const md = Math.abs(cx - nx) + Math.abs(cy - ny) + Math.abs(cz - nz)
          if (md <= 1) {
            const ck = SL.key(cx, cy, cz)
            ;(S.badDigs ||= new Set()).add(ck)
            if (S.badFloors?.has(ck)) S.badDigs.delete(ck)
            const blk = bot.blockAt(new Vec3(cx, cy, cz), false)
            if (blk && blk.boundingBox === 'block') S.own.delete(ck)
            else if (blk && blk.boundingBox !== 'empty') S.own.delete(ck)
          }
        }
      }
      // W46 (w45-l2-bastion s3@13м: 17 золота по шаблону → повторный стоп «вскрою чужой воздух»):
      // если клетка назначения шага (stepMv.to / голова) касается чужого воздуха nk, также исключаем её твёрдый блок из плана.
      if (stepMv?.to) {
        for (const dy of [0, 1]) {
          const tx = stepMv.to.x, ty = stepMv.to.y + dy, tz = stepMv.to.z
          if (Math.abs(tx - nx) + Math.abs(ty - ny) + Math.abs(tz - nz) <= 1) {
            const tk2 = SL.key(tx, ty, tz)
            const tb = bot.blockAt(new Vec3(tx, ty, tz), false)
            if (tb && tb.boundingBox === 'block') {
              ;(S.badDigs ||= new Set()).add(tk2)
              if (S.badFloors?.has(tk2)) S.badDigs.delete(tk2)
              S.own.delete(tk2)
            }
          }
        }
      }
      for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
        const sk = SL.key(nx + dx, ny + dy, nz + dz)
        if (S.own.has(sk)) {
          const sb = bot.blockAt(new Vec3(nx + dx, ny + dy, nz + dz), false)
          if (sb && sb.boundingBox !== 'empty') S.own.delete(sk)
        }
      }
      S.view?.forget?.()
      // W66 (w65-l3 s3@64м,66м: 36 золота по шаблону, но 15× «вскрою чужой воздух» обрывали штрек до срабатывания bubbleBreachUsed!):
      // после 4 отказов «вскрою чужой воздух» сразу включаем S.forceBreach, чтобы пробиться к стене с золотом через breachOk.
      S.foreignAirStops = (S.foreignAirStops || 0) + 1
      if (S.foreignAirStops >= 4 && st.breach && !S.bubbleBreachUsed && !ctl.aborted) {
        S.bubbleBreachUsed = true
        S.forceBreach = true
        log('штрек: повторные проёмы чужого воздуха — переключаюсь на проход со вскрытием', { foreignAirStops: S.foreignAirStops, at: xyz(atNow) })
        return 'next'
      }
      // W73: в режиме chestsOnly сундуки примыкают к чужому воздуху комнаты — включаем пробой быстрее (после 2 стопов).
      if (st.chestsOnly && S.foreignAirStops >= 2 && st.breach && !S.bubbleBreachUsed && !ctl.aborted) {
        S.bubbleBreachUsed = true
        S.forceBreach = true
        log('штрек: сундук за чужим воздухом — переключаюсь на проход со вскрытием', { foreignAirStops: S.foreignAirStops, at: xyz(atNow) })
        return 'next'
      }
      // W169 (w168-l25 s1): после первого bubbleBreachUsed повторные «вскрою чужой воздух» в тонкой стене
      // также продвигаем в безопасный проход со вскрытием (золото на теле, без брута/хоглина, хп>=14).
      const safeForForeignMid = st.breach && !st.goldless && !ctl.aborted &&
        atNow.y > 36 &&
        (S.openBreachPromos || 0) < 12 &&
        mobs(bot, 'piglin_brute', 16).length === 0 &&
        mobs(bot, 'hoglin', 12).length === 0 &&
        (bot.health ?? 20) >= 14 &&
        !(st.lastBreak && gameClock.now() - st.lastBreak < 31000 && mobs(bot, 'piglin', 18).length > 0)
      if (S.foreignAirStops >= 3 && S.bubbleBreachUsed && safeForForeignMid) {
        S.openBreachPromos = (S.openBreachPromos || 0) + 1
        S.foreignAirStops = 0
        S.forceBreach = true
        S.allowMidBreach = true
        if (S.fails.length > 0) S.fails.pop()
        log('штрек: повторный чужой воздух в тонкой стене — безопасный проход со вскрытием', { promos: S.openBreachPromos, at: xyz(atNow) })
        return 'next'
      }
    }
    const openCell = /новый проём после вскрытия у (-?\d+),(-?\d+),(-?\d+)/.exec(ex.why || '')
    if (openCell) {
      // Это открытая соседняя клетка. Закладка ставилась в забой перед ней.
      const ox = Number(openCell[1]), oy = Number(openCell[2]), oz = Number(openCell[3])
      const cellKey = `${ox},${oy},${oz}`
      ;(S.badFloors ||= new Set()).add(cellKey)
      S.badDigs?.delete(cellKey)
      S.own.delete(cellKey)
      // W205 (w204-l25 s4 seq=14/45: 6× «новый проём после вскрытия» по одной вертикальной колонне тонкой стены
      // 78,70,24→78,69,24→78,68,24 и 45,74,33→45,73,34→45,72,33 сжигали 17 мин и 400+ взмахов кирки!):
      // на повторном вскрытии в той же 2×2-колонне баним вертикальную полосу y-1..y+1, чтобы A* сразу обошёл тонкую стену.
      const colKey = `${Math.floor(ox / 2)},${Math.floor(oz / 2)}`
      const colCounts: Map<string, number> = S.openColCounts || (S.openColCounts = new Map())
      const colHits = (colCounts.get(colKey) || 0) + 1
      colCounts.set(colKey, colHits)
      if (colHits >= 2) {
        for (const dy of [-1, 1]) {
          const bandKey = `${ox},${oy + dy},${oz}`
          if (S.own.has(bandKey)) continue
          S.badFloors.add(bandKey)
          S.badDigs?.delete(bandKey)
        }
      }
      S.view?.forget?.()
      // W163 (w162-l2 s2/s4/s1): в тонкой стене бастиона templateView считает окружение сплошным, поэтому строгий
      // штрек рвётся на «новый проём» 10–24× подряд, сжигая 240+ взмахов кирки без золота. После 3 проёмов без
      // сближения >=6 бл. к цели (в золотой броне, без брута/хоглина/злости и при хп>=14) включаем безопасный
      // проход со вскрытием (до 4 раз за заход).
      const dOpen = distanceToGold(atNow)
      if (S.openBreachBestDist == null || dOpen <= S.openBreachBestDist - 6) {
        S.openBreachBestDist = dOpen
        S.openBreachStops = 1
      } else {
        S.openBreachStops = (S.openBreachStops || 0) + 1
      }
      const safeForMidBreach = st.breach && !st.goldless && !ctl.aborted &&
        atNow.y > 36 &&
        (S.openBreachPromos || 0) < 12 &&
        mobs(bot, 'piglin_brute', 16).length === 0 &&
        mobs(bot, 'hoglin', 12).length === 0 &&
        (bot.health ?? 20) >= 14 &&
        !(st.lastBreak && gameClock.now() - st.lastBreak < 31000 && mobs(bot, 'piglin', 18).length > 0)
      // W169 + W197 (w196-l2 s2 treasure 0/26 & l25 s1): пороги 3/2 (W163-2/W169-3), лимит промоций 12,
      // и не засоряем S.fails промотированными проёмами!
      const openNeed = (S.openBreachPromos || 0) > 0 ? 2 : 3
      if (S.openBreachStops >= openNeed && safeForMidBreach) {
        S.openBreachPromos = (S.openBreachPromos || 0) + 1
        S.openBreachStops = 0
        S.forceBreach = true
        S.allowMidBreach = true
        if (S.fails.length > 0) S.fails.pop()
        log('штрек: серия «новый проём» в тонкой стене — безопасный проход со вскрытием', { promos: S.openBreachPromos, dist: Math.round(dOpen), at: xyz(atNow) })
        return 'next'
      }
    }
    log('штрек: стоп', { why: ex.why, done: ex.done, of: r.path.length, at: xyz(atNow), ...(fresh ? { info: S.infoStops } : {}), ...(bubbleStalled ? { stalled: true } : {}) })
    if (bubbleStalled || (S.infoStops || 0) >= 24) {
      // W29 (w28-l25-ne-run s1): в кармане наверху стены (Y=64..79) сначала спуститься к горизонту золота или
      // попробовать 1 план с breachOk, а не банить все 71 цель на 10 минут и выходить с 0 золота!
      if (bubbleStalled && await tryDescendToGold('зацикливание проёмов наверху')) {
        S.infoBubble = null
        S.infoStops = Math.min(S.infoStops || 0, 12)
        return 'next'
      }
      if (bubbleStalled && st.breach && !S.bubbleBreachUsed) {
        S.bubbleBreachUsed = true
        S.forceBreach = true
        S.infoBubble = null
        log('штрек: карман проёмов — пробую проход со вскрытием', { at: xyz(atNow), infoStops: S.infoStops })
        return 'next'
      }
      log('штрек: зацикливание проёмов в кармане — откладываю цели и выхожу', { infoStops: S.infoStops, bubble: S.infoBubble, at: xyz(atNow) })
      const skipTargets = openingTargets?.length && openingTargets.length < tk.tg.length ? openingTargets : tk.tg.map(t => t.k)
      for (const k of skipTargets) st.skip.set(k, routeRetryAt(10 * 60000))
      if (skipTargets.length < tk.tg.length && (S.infoStops || 0) < 24) {
        S.infoBubble = null
        return 'next'
      }
      return 'stop'
    }
    // ND_BAST2_OPENING_HUNKER=1 (поток bast2 27.10, выкл.): проём не заложен, а брут на виду в 14 или увиден за 8 с в 12 бл. — заложиться
    // (defense.hunker: заделка вокруг тела, шаг вглубь своего хода) до нового плана: конюшня −2642 — «новый проём…; закладка нет», через
    // секунду брут в проёме, 12.9 + 9.1 (sr27-bast2-B слот 13, r0-s2; так же A слот 12 и bast R3-P ×2).
    if (process.env.ND_BAST2_OPENING_HUNKER === '1' && !ctl.aborted && /закладка нет|чужой воздух/.test(ex.why || '')) {
      const BM: typeof import('../../brute-memory') = require('../../brute-memory')
      const me = bot.entity.position, now = gameClock.now()
      const seen: any = mobs(bot, 'piglin_brute', 14)[0]
      const near = seen || BM.spots(bot).find(s => now - s.seenAt < 8000 && Math.hypot(s.x - me.x, s.z - me.z) < 12 && Math.abs(s.y - me.y) < 6)
      if (near) {
        const h = await hunker(session, ctl, st, 'проём у брута', seen || null).catch(e => e.message)
        log('штрек: проём у брута — заложился', { hunkered: h, brute: xyz(seen ? seen.position.floored() : near), hp: Math.round(bot.health ?? 0) })
      }
    }
    if (S.fails.length > ((S.openBreachPromos || 0) > 0 ? 20 : 14)) return 'stop'
    return 'next'
  }
}

export { planView }

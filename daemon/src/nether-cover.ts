'use strict'
// Закрытый штрек Ада (агент Ада 14.10, план координатора: корень смертей c2–c19 — ход по поверхности Ада; осторожный человек
// без брони роет ходы в незераке: внутри его не видят пиглины, гасты и скелеты, под ним нет обрыва). Ход 1×2 на своей высоте,
// только по видимому (endportal-descent: копка и установка — гранью из глаз, рентгена нет):
//   • забой копается; жидкость в забое — заткнуть и другой ход; лава и источник воды рядом с новыми клетками — заложить;
//   • видимый воздух вокруг новых клеток тела (бока, крыша, пол) — закрыть блоком: штрек от старта замкнут;
//   • устье в пещеру (воздух впереди или больше трёх проёмов) — окно: onOpen (взгляд из устья), забой заложить, другой ход;
//     обе оси — устья: ступенями вниз под пол пещеры (не ниже minY — над лавовым морем y 31);
//   • старт на открытом (больше трёх проёмов у тела) — сперва вниз на 3 ступени в толщу пола, ход над головой заложить;
//   • руда золота Ада в стенах (goldOk) — копать: самородки падают в штрек, проём за ней закрыть.
// Ответ в форме nether.bore: { ok, dug, moved, placed, mouths, gold, down, why, view }.
import * as gameClock from './game-clock'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import D = require('./endportal-descent')
import { sleep, xyz } from './movement'
import * as lavaNav from './lava-nav'

const N6 = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].map(([x, y, z]) => new Vec3(x, y, z))
const SPIRAL = D.SPIRAL
const LIQUID = /^(water|lava|bubble_column)$/
const GOLD = /^(nether_gold_ore|gilded_blackstone)$/
const GUARDED_GOLD = /^(nether_gold_ore|gilded_blackstone|gold_block|raw_gold_block|gold_ore|deepslate_gold_ore)$/
const BAD_FLOOR = /magma|fire|campfire/
const STOP = /^(bedrock|spawner|gold_block|raw_gold_block|chest|trapped_chest|ender_chest|barrel|nether_portal|end_portal|end_portal_frame)$|^infested_|shulker_box$/
const FOES = /^(piglin|piglin_brute|hoglin|zoglin|skeleton|wither_skeleton|ghast|blaze|magma_cube)$/
const key = p => `${p.x},${p.y},${p.z}`
const airish = b => !!b && b.boundingBox === 'empty' && !LIQUID.test(b.name) && b.name !== 'nether_portal'
// Клетка ног над низким полом (песок душ 0.875): floored — клетка самого песка, голова тогда в трёх клетках, и шаг в вырытые две
// не проходит (d8-7-1, долина душ: «в забой не шагнул» ×43). Как nether.bore — над верхом опоры.
const feetCell = bot => {
  const f = (require('./fortify') as typeof import('./fortify')).feetCell(bot)
  try { const s = (require('./navigation/geometry') as typeof import('./navigation/geometry')).supportAt(bot, bot.entity.position, 0.04); if (s && Math.ceil(s.top - 1e-3) > f.y) f.y = Math.ceil(s.top - 1e-3) } catch {}
  return f
}
const bodyOf = F => [F, F.offset(0, 1, 0)]
const lavaBelow = bot => { try { return (require('./cast') as typeof import('./cast')).hearLava(bot, { radius: 20 }).some(h => h.below && h.flat <= 8) } catch { return false } }
const stairObstacle = (bot, name: string) => STOP.test(name) || BAD_FLOOR.test(name) || (GUARDED_GOLD.test(name) && piglinsNearHonest(bot))
// Разрешение вскрыть ступень со старого пола. Сам шаг отдельно проверяет judgeStep после каждого вскрытия.
function safeStairDir (bot, F, d, out) {
  const [dx, dz] = d
  const N = F.offset(dx, 0, dz)
  if (out?.mouthSet?.has(key(N))) return false
  const stepBlock = D.seen(bot, N.offset(0, -1, 0))
  if (stepBlock && (stepBlock.boundingBox !== 'block' || stairObstacle(bot, stepBlock.name))) return false
  const face = bodyOf(N).map(p => D.seen(bot, p))
  if (face.some(b => b && (LIQUID.test(b.name) || stairObstacle(bot, b.name)))) return false
  if (!stepBlock && !face.some(b => b?.boundingBox === 'block')) return false
  // If the block under the stair step is visibly air/liquid, it is a confirmed 1-block shelf over a drop/lava.
  const underStep = D.seen(bot, F.offset(dx, -2, dz))
  if (underStep && (underStep.boundingBox !== 'block' || BAD_FLOOR.test(underStep.name))) return false
  const dropHazard = (x: number, z: number) => {
    const b1 = D.seen(bot, N.offset(x, -1, z))
    if (!b1 || (!airish(b1) && !LIQUID.test(b1.name))) return false
    if (LIQUID.test(b1.name)) return true
    const b2 = D.seen(bot, N.offset(x, -2, z))
    return !b2 || b2.boundingBox !== 'block' || BAD_FLOOR.test(b2.name) || LIQUID.test(b2.name)
  }
  // Forward past the step OR either lateral flank of the step drops off into visible air/lava.
  if (dropHazard(dx, dz) || dropHazard(-dz, dx) || dropHazard(dz, -dx)) return false
  return true
}
function onNarrowLedge (bot, F) {
  let dropSides = 0
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const b1 = D.seen(bot, F.offset(dx, -1, dz))
    if (b1 && LIQUID.test(b1.name)) return true
    if (b1 && airish(b1)) {
      const b2 = D.seen(bot, F.offset(dx, -2, dz))
      if (!b2 || b2.boundingBox !== 'block' || BAD_FLOOR.test(b2.name) || LIQUID.test(b2.name)) {
        dropSides++
        // W172 (w171-l25 s2@1.2м: ne_burrow на краю обрыва (30,60,8) сбросил бота на 21 бл. в лавовое море!):
        // если хотя бы с одной стороны виден глубокий обрыв (>=4 бл. воздуха/лавы вниз) — это край скалы, вниз не копаем!
        const b3 = D.seen(bot, F.offset(dx, -3, dz))
        const b4 = D.seen(bot, F.offset(dx, -4, dz))
        const open3 = !!b3 && (airish(b3) || LIQUID.test(b3.name))
        const open4 = !!b4 && (airish(b4) || LIQUID.test(b4.name))
        if (open3 && open4) return true
      }
    }
  }
  return dropSides >= 2
}

// Что видно вокруг клеток cells (кроме них самих и except): проёмы (воздух), жидкость под заклад, золото в стенах.
function around (bot, cells, except = []) {
  const skip = new Set([...cells, ...except].map(key))
  const open = []; const wet = []; const gold = []
  for (const c of cells) {
    for (const n of N6) {
      const q = c.plus(n)
      if (skip.has(key(q))) continue
      skip.add(key(q))
      const b = D.seen(bot, q)
      if (!b) continue
      if (LIQUID.test(b.name)) { if (b.name === 'lava' || D.waterSource(b)) wet.push(q); continue }
      if (airish(b)) open.push(q)
      else if (GOLD.test(b.name)) gold.push(q)
    }
  }
  // Снизу вверх: блок сбоку встаёт на пол, крыша — на стену.
  open.sort((a, b) => a.y - b.y)
  return { open, wet, gold }
}

function touchingFireOrLavaBlock (bot): boolean {
  if (!bot?.blockAt || !bot?.entity?.position) return false
  const p = bot.entity.position
  for (const dx of [-0.3, 0, 0.3]) for (const dz of [-0.3, 0, 0.3]) for (const dy of [-0.01, 0.05, 1.7]) {
    const b = bot.blockAt(p.offset(dx, dy, dz).floored())
    if (b && /^(fire|soul_fire|lava|flowing_lava|magma_block)$/.test(b.name || '')) return true
  }
  return false
}

// Закрыть видимое вокруг cells: жидкость, затем проёмы. Сколько не закрылось.
// W173 + W180 (w172-l25 s1, w179-l25 s1/s4 Wither/Brute 13→0 / 8→0, l3 s4 fire 10→1):
// если указан threatPos (ближайший брут/хоглин/иссушитель), сначала закрываем проёмы со стороны врага;
// внутри цикла проверяем ctl.aborted, падение хп (opts.hpAbort) и горение без FR (opts.fireAbort), чтобы не стоять
// под смертельными ударами на заблокированной клетке!
async function seal (bot, cells, except, out, threatPos: any = null, opts: { ctl?: any; hpAbort?: number; fireAbort?: boolean; closeBlockBail?: boolean } = {}) {
  const a = around(bot, cells, except)
  if (threatPos) {
    const maxBodyY = cells.reduce((m: number, c: any) => Math.max(m, c.y), -Infinity)
    a.open.sort((p, q) => {
      const pRoof = p.y > maxBodyY ? 1 : 0
      const qRoof = q.y > maxBodyY ? 1 : 0
      if (pRoof !== qRoof) return pRoof - qRoof
      const dp = Math.hypot(p.x + 0.5 - threatPos.x, p.z + 0.5 - threatPos.z)
      const dq = Math.hypot(q.x + 0.5 - threatPos.x, q.z + 0.5 - threatPos.z)
      if (Math.abs(dp - dq) > 0.05) return dp - dq
      return p.y - q.y
    })
  }
  let left = 0
  const queue = [...a.wet, ...a.open]
  for (let i = 0; i < queue.length; i++) {
    const q = queue[i]
    if (opts.ctl?.aborted) { left += queue.length - i; break }
    const hpNow = bot.health ?? 20
    if (opts.hpAbort != null && hpNow <= opts.hpAbort) {
      out.danger = `удар в упор во время закладки (хп ${Math.round(hpNow)})`
      out.meleeTooClose = true
      left += queue.length - i
      break
    }
    if (opts.fireAbort && hpNow <= 10 && !!(bot.entity && (bot.entity.isOnFire || ((bot.entity.metadata?.[0] ?? 0) & 1) !== 0)) && touchingFireOrLavaBlock(bot)) {
      out.danger = `горение без FR во время закладки (хп ${Math.round(hpNow)})`
      left += queue.length - i
      break
    }
    if (await D.placeAt(bot, q, opts.ctl)) out.placed++
    else {
      left++
      // W180: если при близком бруте/иссушителе на малом хп (<=10) даже 1-я стенка в сторону врага не встала —
      // не перебираем ещё 8 клеток под ударами, сразу уступаем flee!
      if (opts.closeBlockBail && i === 0) {
        out.danger = `стена перед врагом не встала на малом хп (${Math.round(hpNow)})`
        out.meleeTooClose = true
        left += queue.length - i - 1
        break
      }
    }
  }
  return left
}

// W181 (w180-l25 s3@2.6м Zombified Piglin 7→0, s4@51.5м Skeleton+Zombified Piglin 16→0 внутри ne_burrow):
// учитываем любого враждебного/атакующего моба в радиусе 10 бл., а не только brute/wither/hoglin/piglin.
function nearestCloseMelee (bot, radius = 10) {
  const me = bot?.entity?.position
  if (!me || !bot?.entities) return null
  const ALWAYS_HOSTILE = /^(piglin_brute|hoglin|zoglin|wither_skeleton|skeleton|stray|bogged|blaze|magma_cube|ghast|zombie|husk|drowned|creeper|spider|cave_spider|slime|witch|pillager|vindicator|breeze|phantom)$/
  let best: any = null, bestD = Infinity
  for (const e of Object.values(bot.entities) as any[]) {
    if (!e || e === bot.entity || !e.position || e.isValid === false) continue
    const d = e.position.distanceTo(me)
    if (d > radius || d >= bestD) continue
    const name = String(e.name || '')
    const isThreat = ALWAYS_HOSTILE.test(name) ||
      (name === 'piglin' && typeof piglinHostileNow === 'function' && piglinHostileNow(bot, e)) ||
      (name === 'zombified_piglin' && (e.aggressive === true || ((e.metadata?.[15] ?? 0) & 4) !== 0 || (bot.health ?? 20) < 20 || d <= 6)) ||
      (name === 'enderman' && (e.aggressive === true || ((bot.health ?? 20) < 20 && d <= 8)))
    if (!isThreat) continue
    best = e; bestD = d
  }
  return best
}

// Honest check (sight + subtitles only): are Piglins or Brutes close enough that breaking
// a Piglin-guarded block (nether_gold_ore, gilded_blackstone, etc.) would anger them through walls?
function piglinsNearHonest (bot): boolean {
  try {
    const eyesSeen = (require('./perception/eyes') as typeof import('./perception/eyes')).entities(bot, { radius: 24 })
      .some(e => e.seen && e.dist != null && e.dist <= 24 && /^piglin(_brute)?$/.test(e.name))
    if (eyesSeen) return true
    const earsNear = (require('./perception/senses') as typeof import('./perception/senses')).heard(bot, { sinceMs: 12000 })
      .some(h => /^piglin(_brute)?$/.test(h.who || '') && h.band !== 'далеко')
    return earsNear
  } catch { return false }
}

function piglinHostileNow (bot, e): boolean {
  if (e.aggressive === true) return true
  try {
    const T: typeof import('./bastion/take-gold-block') = require('./bastion/take-gold-block')
    const ent = bot.entities?.[e.id]
    if (ent && T.aggressive(bot, ent)) return true
    if (bot.inventory?.slots && !T.goldWorn(bot)) return true
  } catch {}
  if (bot._ndGoldBreakAt && gameClock.now() - bot._ndGoldBreakAt < 35000) return true
  return false
}

// Stop at the first newly visible melee threat, before observation or another swing.
const mouthThreat = bot => {
  if(process.env.ND_COVER_MOUTH_GUARD!=='1'&&process.env.ND_BRUTE_MEMORY!=='1')return null
  try{
    const ents = (require('./perception/eyes') as typeof import('./perception/eyes')).entities(bot,{radius:24})
    let foe: any = ents.find(e=>e.seen&&e.dist!=null&&e.dist<=24&&(
      /^(piglin_brute|hoglin|zoglin)$/.test(e.name) ||
      (e.name==='piglin' && e.dist<=16 && piglinHostileNow(bot, e))
    ))||null
    // W203 (w202-l25 s4@9.1м: nether_tunnel на (76,65,23) вошёл в Брута с фланга/спины вне узкого FOV eyes.entities!):
    // честная 360°-проверка прямого луча видимости (seesMob, без рентгена) для piglin_brute <= 12 бл.
    if (!foe && bot?.entity?.position && bot?.entities) {
      const T: typeof import('./bastion/take-gold-block') = require('./bastion/take-gold-block')
      if (typeof T?.mobs === 'function' && typeof T?.seesMob === 'function') {
        const b360 = T.mobs(bot, 'piglin_brute', 12).find((e: any) => T.seesMob(bot, e))
        if (b360) foe = { id: b360.id, name: b360.name, seen: true, pos: b360.position, dist: b360.position.distanceTo(bot.entity.position) }
      }
    }
    // This ray contact can vanish as soon as the opening is plugged, before the next sampler tick.
    if(foe&&foe.name==='piglin_brute'&&process.env.ND_BRUTE_MEMORY==='1')(require('./brute-memory') as typeof import('./brute-memory')).observe(bot,true)
    return foe
  }catch{return null}
}
function stairGuard (session,ctl,out) {
  if(process.env.ND_COVER_MOUTH_GUARD!=='1'&&process.env.ND_BRUTE_MEMORY!=='1')return{}
  return{threat:()=>!!mouthThreat(session.bot),guard:async(F,d)=>closeThreat(session,ctl,F,F.offset(d[0],0,d[1]),out)}
}
async function closeThreat (session,ctl,F,N,out) {
  const bot=session.bot,foe=mouthThreat(bot)
  if(!foe)return null
  const result={danger:true,mouth:true,why:`${foe.name}: stopped at a newly visible opening`}
  out.danger=result.why
  out.unsealed=Math.max(1,out.unsealed||0)
  if(out.mouthSet)out.mouthSet.add(key(N))
  // An interrupted body belongs to its new intent. Do not place or fake a retreat under that intent.
  if(ctl.aborted)return result
  try{bot.setControlState('forward',false);bot.setControlState('back',false)}catch{}
  // If a movement was interrupted, return only to this step's actual previous cell on observed support.
  if(!feetCell(bot).equals(F)) {
    const floor=D.seen(bot,F.offset(0,-1,0))
    out.retreat='no observed level return'
    const now=feetCell(bot)
    if(now.y===F.y&&Math.abs(now.x-F.x)+Math.abs(now.z-F.z)===1&&floor&&floor.boundingBox==='block'&&!BAD_FLOOR.test(floor.name)&&
        bodyOf(F).every(p=>airish(D.seen(bot,p))))out.retreat=await D.walkInto(bot,ctl,F,0,true)?'confirmed':'attempt failed'
  }
  const curF = feetCell(bot)
  const tried = new Set<string>()
  const plugCell = async (p: any) => {
    if (ctl.aborted) return false
    const k = key(p)
    if (tried.has(k)) return false
    tried.add(k)
    if (bodyOf(curF).some(c => c.equals(p))) return false
    const b = D.seen(bot, p) || (typeof bot.blockAt === 'function' && p.distanceTo(curF) <= 2.2 ? bot.blockAt(p) : null)
    if (b && airish(b) && await D.placeAt(bot, p, ctl)) { out.placed++; return true }
    return false
  }
  // 1. Сначала заткнуть пробитый забой [N, N+y, N-y].
  for (const p of [N, N.offset(0, 1, 0), N.offset(0, -1, 0)]) {
    if (ctl.aborted) break
    await plugCell(p)
  }
  // 2. W14-1d: если угроза видна из другого открытого проёма тоннеля/коридора (wave13-goal слот 4: unsealed=5,
  // пиглин зашёл по открытому коридору и убил тело), немедленно закрываем 1×2 проём в сторону врага и остальные
  // открытые грани у тела ДО возврата из closedBore.
  const sideDirs: [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1]]
  if (foe.pos) {
    const fdx = foe.pos.x - (curF.x + 0.5)
    const fdz = foe.pos.z - (curF.z + 0.5)
    sideDirs.sort((a, b) => (b[0] * fdx + b[1] * fdz) - (a[0] * fdx + a[1] * fdz))
  }
  for (const [dx, dz] of sideDirs) {
    if (ctl.aborted) break
    await plugCell(curF.offset(dx, 0, dz))
    await plugCell(curF.offset(dx, 1, dz))
  }
  if (!ctl.aborted) await plugCell(curF.offset(0, 2, 0))
  const left = around(bot, bodyOf(curF))
  out.unsealed = left.open.length + left.wet.length
  // This is a collision barrier, not a claim that cached LOS or a hit already in flight was cancelled.
  return result
}

// Шаг штрека из клетки ног в сторону d. { ok } | { mouth, why } | { why }.
async function closedStep (session, ctl, d, opts, out) {
  const bot = session.bot
  const hp0 = bot.health ?? 20
  const F = feetCell(bot)
  const N = F.offset(d[0], 0, d[1])
  const cells = [N.offset(0, 1, 0), N]
  const breach = async () => {
    if (!lavaNav.on(session)) return null
    const wet = lavaNav.hazard(session)
    if (wet) lavaNav.rewind(session)
    if (!await lavaNav.sealOpened(session, ctl, cells)) return null
    const why = 'lava-nav: visible lava opened; forward step cancelled'
    if (wet) { out.danger = why; return { danger: true, why } } // тело в лаве — аварийный отход (как раньше)
    // W156 #2: тело сухо, видимая лава заткнута (sealOpened) — шаг отменён, но штрек НЕ прерываем целиком.
    // Раньше здесь был TACTICAL abort-and-repeat: тот же лавовый путь гонялся заново (W155 r2/s3 TIMEOUT:bastion).
    // Забой заложить, коридор жив — closedBore сделает боковой обход кармана и возобновит ход к цели.
    if (!ctl.aborted) await refill()
    return { lava: true, why }
  }
  const refill = async () => { for (const c of [N, N.offset(0, 1, 0)]) if (await D.placeAt(bot, c)) out.placed++ }
  // W15-3a: при вскрытии кармана лавы (wave14-goal слот 1: nether_tunnel шагнул в (2,68,66) прямо в лаву)
  // немедленно заткнуть видимую лаву вокруг забоя и сам забой, НЕ шагая вперёд (даже когда ND_LAVA_NAV выкл.).
  const lavaExposed = () => {
    const wet: any[] = []
    const seenKeys = new Set<string>()
    const addIfWet = (p: any, allowDirect: boolean) => {
      const k = key(p)
      if (seenKeys.has(k)) return
      seenKeys.add(k)
      const b = D.seen(bot, p) || (allowDirect && typeof bot.blockAt === 'function' ? bot.blockAt(p) : null)
      if (b && LIQUID.test(b.name)) wet.push(p)
    }
    for (const c of cells) {
      addIfWet(c, true)
      for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
        const q = c.offset(dx, dy, dz)
        if (bodyOf(F).some(bp => bp.equals(q))) continue
        addIfWet(q, false)
      }
    }
    return wet
  }
  const sealLavaPocket = async () => {
    const wet = lavaExposed()
    if (!wet.length) return null
    if (lavaNav.on(session)) {
      if (lavaNav.hazard(session)) lavaNav.rewind(session)
      await lavaNav.sealOpened(session, ctl, cells).catch(() => false)
      lavaNav.rewind(session)
    }
    if (!ctl.aborted) {
      for (const q of wet) {
        if (ctl.aborted) break
        if (await D.placeAt(bot, q, ctl)) out.placed++
      }
      await refill()
    }
    out.danger = 'лава вскрыта у забоя — заткнул, шаг отменён'
    return { danger: true, why: out.danger }
  }
  const lavaStepUnsafe = () => {
    if (bot.entity?.isInLava) return true
    if (typeof bot.blockAt !== 'function') return false
    return [N, N.offset(0, 1, 0), N.offset(0, -1, 0)].some(p => {
      const b = bot.blockAt(p)
      return !!b && LIQUID.test(b.name)
    })
  }
  const hurtStop = async () => {
    if ((bot.health ?? 20) >= hp0 - 0.5) return null
    const tr = await closeThreat(session, ctl, F, N, out)
    if (tr) return tr
    if (!ctl.aborted) await refill()
    out.danger = 'урон в штреке — остановил копку'
    return { danger: true, why: out.danger }
  }
  // Устье, вскрытое и заложенное в этом же ходе, второй раз не вскрывать (d5-6-2: одно устье ×3 — пиглины заметили). Память — на
  // вызов закрытого хода: общая на сессию запирала тело навсегда (d9: «устье (уже видел)» ×2576, 90 мин у портала).
  const mouths = opts.mouths || new Set()
  if (mouths.has(key(N)) && !opts.corridor) return { mouth: true, why: 'устье (уже видел)' }
  for (const c of cells) {
    const danger=await closeThreat(session,ctl,F,N,out)
    if(danger)return danger
    const b = D.seen(bot, c)
    if (!b) return { why: 'забой не виден' }
    if (LIQUID.test(b.name)) { if (await D.placeAt(bot, c)) out.placed++; return { why: `${b.name} в забое — заткнул` } }
    if (STOP.test(b.name)) return { why: `${b.name} в забое` }
    if (GUARDED_GOLD.test(b.name) && piglinsNearHonest(bot)) return { why: `${b.name} в забое (пиглины рядом)` }
    if (b.boundingBox === 'empty') continue
    const r = await D.digCell(bot, session.mcData, c)
    if (!r.ok) return { why: r.why }
    if (!bot._ndDugCells || bot._ndDugCellsWorld !== bot.world) { bot._ndDugCells = new Set(); bot._ndDugCellsWorld = bot.world }
    if (bot._ndDugCells.size > 4000) bot._ndDugCells.clear()
    bot._ndDugCells.add(`${Math.floor(c.x)},${Math.floor(c.y)},${Math.floor(c.z)}`)
    out.dug++
    if (GUARDED_GOLD.test(b.name)) bot._ndGoldBreakAt = gameClock.now()
    const fluid = await breach(); if (fluid) return fluid
    const pocket = await sealLavaPocket(); if (pocket) return pocket
    const exposed=await closeThreat(session,ctl,F,N,out)
    if(exposed)return exposed
    const hurt = await hurtStop(); if (hurt) return hurt
  }
  const fluid = await breach(); if (fluid) return fluid
  const pocketPre = await sealLavaPocket(); if (pocketPre) return pocketPre
  const danger=await closeThreat(session,ctl,F,N,out)
  if(danger)return danger
  const hurtPre = await hurtStop(); if (hurtPre) return hurtPre
  if (ctl.aborted) return { why: 'прервано' }
  const a = around(bot, cells, bodyOf(F))
  const front = cells.map(c => c.offset(d[0], 0, d[1]))
  if (a.open.some(q => front.some(f => f.equals(q))) || a.open.length > 3) {
    const known = mouths.has(key(N))
    if (!known) {
      out.mouths++
      mouths.add(key(N))
      if (opts.onOpen) { try { const v = await opts.onOpen({ at: xyz(N), open: a.open.length }); if (v) out.view = v } catch {} }
    }
    // Закрытый коридор по полу пещеры (Codex q9: короткий закрытый пролёт): пол под забоем — видимый твёрдый, бока — блоками
    // отсюда, крыша — из новой клетки (грань прежней крыши видна оттуда). Фронт открыт — цена (окно 1×2 вперёд). Пол над пустотой
    // не мостим (честная грань пола из своей клетки не видна): там — закладка и другой ход.
    const flr = D.seen(bot, N.offset(0, -1, 0))
    // Враги на виду (пиглины без нашего золота, бруты, хоглины, скелеты, гасты) — коридор с открытым фронтом не строить: они идут
    // к нему (g2-5-2, g2-7-2: прибытие, коридор, пиглины — смерть на 1-й мин). Закладка и другой ход.
    // Пиглины — тоже повод не строить коридор и с золотой вещью: открытый фронт через двор бастиона выводил к брутам (g10: с
    // поблажкой для пиглинов при золоте — 3 смерти от брутов из 6).
    const foes = (() => { try { return (require('./perception/eyes') as typeof import('./perception/eyes')).entities(bot, { radius: 32 }).some(e => e.seen && e.dist != null && e.dist <= 24 && FOES.test(e.name)) } catch { return false } })()
    if (opts.corridor && !foes && !(opts.stop && out.view && opts.stop(out.view)) && flr && flr.boundingBox === 'block' && !BAD_FLOOR.test(flr.name) &&
      (require('./sealed') as typeof import('./sealed')).fillerCount(bot) >= 24 && !a.wet.length) {
      const sides = a.open.filter(q => q.y <= N.y + 1 && q.y >= N.y && !front.some(f => f.equals(q)))
      let ok = true
      for (const q of sides) { if (await D.placeAt(bot, q)) out.placed++; else { ok = false; break } }
      const pocketCorridor = await sealLavaPocket(); if (pocketCorridor) return pocketCorridor
      const moveCtl = { get aborted () { return ctl.aborted || lavaStepUnsafe() || (lavaNav.on(session) && lavaNav.hazard(session)) || ((process.env.ND_COVER_MOUTH_GUARD === '1' || process.env.ND_BRUTE_MEMORY === '1') && !!mouthThreat(bot)) } }
      const moved=ok&&await D.walkInto(bot,moveCtl,N,0,true)
      const fluid = await breach(); if (fluid) return fluid
      const danger=await closeThreat(session,ctl,F,N,out)
      if(danger)return danger
      if (moved) {
        out.moved++
        out.corridor = (out.corridor || 0) + 1
        const roof = N.offset(0, 2, 0)
        const rb = D.seen(bot, roof)
        if (rb && airish(rb)) { if (await D.placeAt(bot, roof)) out.placed++; else out.unsealed++ }
        return { ok: true, corridor: true }
      }
    }
    await refill()
    return { mouth: true, why: known ? 'устье (уже видел)' : `устье в пещеру (проёмов ${a.open.length})` }
  }
  const fl = D.seen(bot, N.offset(0, -1, 0))
  if (fl && BAD_FLOOR.test(fl.name)) { await refill(); return { why: `${fl.name} под ногами` } }
  for (const q of a.wet) {
    if (await D.placeAt(bot, q)) { out.placed++; continue }
    await refill()
    return { why: 'жидкость у забоя не заложил' }
  }
  const floor = N.offset(0, -1, 0)
  if (a.open.some(q => q.equals(floor))) {
    if (!(await D.placeAt(bot, floor))) { await refill(); return { why: 'пол забоя не встал' } }
    out.placed++
  }
  // W15-3a: финальная проверка кармана лавы прямо перед шагом в N.
  const pocketWalk = await sealLavaPocket(); if (pocketWalk) return pocketWalk
  // W128/s29: отсутствие видимого проёма ещё не подтверждает пол. После
  // закладки ещё раз смотрим на опору, а шаг завершаем в центре на той же высоте.
  const support = D.seen(bot, floor)
  if (support?.boundingBox !== 'block' || BAD_FLOOR.test(support.name)) {
    if (!ctl.aborted) await refill()
    return { why: 'пол забоя не подтверждён' }
  }
  // Не шагнул (угол, низкий потолок) — забой заложить: открытый проём у тела следующий старт считал «открытым» (d8-7-1).
  const moveCtl = { get aborted () { return ctl.aborted || lavaStepUnsafe() || (lavaNav.on(session) && lavaNav.hazard(session)) || ((process.env.ND_COVER_MOUTH_GUARD === '1' || process.env.ND_BRUTE_MEMORY === '1') && !!mouthThreat(bot)) } }
  const moved=await D.walkInto(bot,moveCtl,N,0,true)
  const movedFluid = await breach(); if (movedFluid) return movedFluid
  const afterMove=await closeThreat(session,ctl,F,N,out)
  if(afterMove)return afterMove
  const hurtAfter = await hurtStop(); if (hurtAfter) return hurtAfter
  if (!moved) { if (!ctl.aborted) await refill(); return { why: 'в забой не шагнул' } }
  out.moved++
  out.unsealed += await seal(bot, cells, bodyOf(F), out)
  // Золото в стенах: самородки падают в штрек (подбор — рамка тела +1 бл.); вскрытую за рудой лаву или угрозу закрыть СРАЗУ.
  // Пиглины видны или слышны рядом — руду в стене не трогать (Block.playerWillDestroy злит взрослых в ±16 сквозь стены).
  if (opts.goldOk && opts.goldOk() && !piglinsNearHonest(bot)) {
    // Только стены и потолок: руда в полу под телом — это сам пол (d9-7-2: копнул руду под ногами — падение с y 87 на 49).
    for (const q of around(bot, cells, bodyOf(F)).gold.filter(q => q.y >= N.y)) {
      if (piglinsNearHonest(bot)) break
      const r = await D.digCell(bot, session.mcData, q)
      if (!r.ok) continue
      if (!bot._ndDugCells || bot._ndDugCellsWorld !== bot.world) { bot._ndDugCells = new Set(); bot._ndDugCellsWorld = bot.world }
      bot._ndDugCells.add(`${Math.floor(q.x)},${Math.floor(q.y)},${Math.floor(q.z)}`)
      out.gold++
      bot._ndGoldBreakAt = gameClock.now()
      if (lavaNav.on(session)) {
        if (lavaNav.hazard(session)) lavaNav.rewind(session)
        if (await lavaNav.sealOpened(session, ctl, [q])) {
          out.danger = 'lava-nav: visible lava opened behind wall gold ore'
          lavaNav.rewind(session)
          return { danger: true, why: out.danger }
        }
      }
      const oreThreat = await closeThreat(session, ctl, N, q, out)
      if (oreThreat) return oreThreat
      // @ts-expect-error movement.sleep(ms) — ctl лишний: пауза не прерывается по ctl; поведение не трогаю.
      await sleep(300, ctl)
      out.unsealed += await seal(bot, [q], cells, out)
    }
  }
  return { ok: true }
}

// Вниз на n ступеней честной лестницей (endportal-descent.stairStep, без платных спусков) и закрыть ход над собой.
async function descend (session, ctl, n, d, out, minY) {
  const bot = session.bot
  let k = Math.max(0, SPIRAL.findIndex(s => s[0] === d[0] && s[1] === d[1]))
  let went = 0
  for (let i = 0; i < n && !ctl.aborted; i++) {
    if (!bot.entity.onGround) { out.downWhy = 'не на опоре'; break }
    if ((require('./tactics/lava-escape') as typeof import('./tactics/lava-escape')).inLava(bot)) { out.downWhy = 'тело в лаве'; break }
    // Ступень проваливается до 3 бл. (видимое дно) — запас к minY; лава слышна ниже рядом — не вниз (d2-7-1: спуски до y 31, лава).
    if (feetCell(bot).y - 4 < minY) { out.downWhy = `ниже ${minY} не иду`; break }
    if (lavaBelow(bot)) { out.downWhy = 'лава слышна ниже'; break }
    // Если соседний пол пока скрыт стеной, открываем её по одному блоку. За стеной тоже может быть золото.
    const F = feetCell(bot)
    // W203 (w202-l25 s4@9.1м): проверяем видимую угрозу (Брута/хоглина) ДО каждого шага спуска!
    const preThreat = await closeThreat(session, ctl, F, F, out)
    if (preThreat) { out.danger = preThreat.why; out.downWhy = preThreat.why; break }
    const only = d => safeStairDir(bot, F, d, out)
    const bricks = { test: (name: string) => stairObstacle(bot, name) }
    const r = await D.stairStep(session, ctl, k, { careful: true, noDrop: true, early: true, only, bricks, ...stairGuard(session,ctl,out) })
    out.dug += r.dug || 0
    out.placed += r.placed || 0
    if(r.danger){out.danger=r.why;out.downWhy=r.why;break}
    if (!r.moved) { out.downWhy = r.why; break }
    k = r.k
    went++
  }
  out.down += went
  if (went&&!out.danger) out.unsealed += await seal(bot, bodyOf(feetCell(bot)), [], out)
  return went
}

// Безопасный вертикальный спуск внутри своей клетки (например, из закрытой коробки под гастом, где боковые стены
// открывают линию огня): только при твёрдом безопасном поле, без слышимой лавы ниже и выше minY, с закладкой потолка.
async function digDownInPlace (session, ctl, depth, out, minY) {
  const bot = session.bot
  let went = 0
  for (let i = 0; i < depth && !ctl.aborted; i++) {
    if (!bot.entity || bot.entity.onGround === false) { out.downWhy = 'не на опоре'; break }
    if ((require('./tactics/lava-escape') as typeof import('./tactics/lava-escape')).inLava(bot)) { out.downWhy = 'тело в лаве'; break }
    const F = feetCell(bot)
    if (F.y - 3 < minY) { out.downWhy = `ниже ${minY} не иду`; break }
    if (lavaBelow(bot)) { out.downWhy = 'лава слышна ниже'; break }
    const below = D.seen(bot, F.offset(0, -1, 0))
    if (!below || below.boundingBox !== 'block' || BAD_FLOOR.test(below.name) || LIQUID.test(below.name) || STOP.test(below.name)) {
      out.downWhy = below ? `под ногами ${below.name}` : 'пол не виден'
      break
    }
    if (GUARDED_GOLD.test(below.name) && piglinsNearHonest(bot)) { out.downWhy = `${below.name} под ногами (пиглины рядом)`; break }
    const below2 = D.seen(bot, F.offset(0, -2, 0))
    // Убирать единственную опору над неизвестным провалом нельзя. В этом
    // случае closedBore пробует боковую ступень, оставаясь на прежнем полу.
    if (!below2 || below2.boundingBox !== 'block' || LIQUID.test(below2.name) || BAD_FLOOR.test(below2.name)) {
      out.downWhy = below2 ? `под полом ${below2.name}` : 'опора под полом не видна'
      break
    }
    const downTarget = F.offset(0, -1, 0)
    const r = await D.digCell(bot, session.mcData, downTarget)
    if (!r.ok) { out.downWhy = r.why; break }
    if (!bot._ndDugCells || bot._ndDugCellsWorld !== bot.world) { bot._ndDugCells = new Set(); bot._ndDugCellsWorld = bot.world }
    bot._ndDugCells.add(`${Math.floor(downTarget.x)},${Math.floor(downTarget.y)},${Math.floor(downTarget.z)}`)
    out.dug++
    if (GUARDED_GOLD.test(below.name)) bot._ndGoldBreakAt = gameClock.now()
    for (let t = 0; t < 12 && !ctl.aborted && (feetCell(bot).y >= F.y || bot.entity.onGround === false); t++) await sleep(50)
    if (feetCell(bot).y >= F.y) { out.downWhy = 'вниз не опустился'; break }
    if (bot.entity.onGround === false) { out.downWhy = 'не на опоре'; break }
    went++
  }
  out.down += went
  if (went && !out.danger && !ctl.aborted) out.unsealed += await seal(bot, bodyOf(feetCell(bot)), [], out)
  return went
}

export function shelfApproachPath(bot, start, target) {
  const { walkable }: typeof import('./walkable') = require('./walkable')
  const parents = new Map<string, any>()
  const view = { blockAt: p => D.seen(bot, p) }
  const nodes = walkable(view, start, { radius: 8, maxNodes: 180, onReach: (p, from) => parents.set(key(p), from) })
  const distance = p => Math.hypot(target.x - p.x, target.z - p.z)
  const cost = node => distance(node.pos) + node.d / 4
  const best = nodes.reduce((a, b) => cost(a) <= cost(b) ? a : b)
  const path = []
  for (let at = best.pos; parents.has(key(at)); at = parents.get(key(at))) path.push(at)
  return path.reverse()
}

async function closedBore (session, ctl, target, { deadline = gameClock.now() + 40000, maxSteps = 24, onOpen = null, goldOk = null, minY = 40, stop = null, adjacent = false, arrivalRadius = null, own = null, descendFirst = 0, approachWall = false }: any = {}) {
  const bot = session.bot
  const out: any = { dug: 0, placed: 0, moved: 0, mouths: 0, gold: 0, down: 0, unsealed: 0 }
  const mouthSet = new Set()
  Object.defineProperty(out, 'mouthSet', { value: mouthSet, enumerable: false })
  const grounded = () => bot.entity.onGround !== false
  const remember = () => { if (own && grounded()) for (const p of bodyOf(feetCell(bot))) own.add(key(p)) }
  const done = (ok, why = undefined) => { remember(); return { ok, ...out, why, at: xyz(bot.entity.position) } }
  const stopped = () => ctl.aborted || !grounded()
  const interrupted = () => done(false, ctl.aborted ? 'прервано' : 'не на опоре')
  if (stopped()) return interrupted()
  try { bot.pathfinder.setGoal(null) } catch {}
  const same = (a, b) => !!a && !!b && a[0] === b[0] && a[1] === b[1]
  const axesNow = () => {
    const F = feetCell(bot)
    const dx = target.x - F.x; const dz = target.z - F.z
    const main = Math.abs(dx) >= Math.abs(dz) ? [Math.sign(dx), 0] : [0, Math.sign(dz)]
    const side = main[0] ? [0, Math.sign(dz) || 1] : [Math.sign(dx) || 1, 0]
    return { main, side }
  }
  const toward = () => [axesNow().main]
  // Обход пещеры вдоль стены (Codex q9: «обход по вскрытой стене»): выбранная сторона держится, пока главная ось не откроется;
  // главную — не чаще раза в 3 шага обхода (иначе туда-сюда у устья: d3-5-1, 24 шага на месте, 72 блока). Назад — ограниченно.
  const isPerp = (a, b) => !!a && !!b && (a[0] || a[1]) && (b[0] || b[1]) && (a[0] * b[0] + a[1] * b[1] === 0)
  let detour = null
  let skipMain = 0
  let last = null
  const startF = feetCell(bot)
  let bestDist = Math.hypot(target.x - startF.x, target.z - startF.z)
  let backSteps = 0
  // Клетки, пройденные этим вызовом: в них не возвращаться — обход у устьев ходил по кругу (g7-6-1: «24 шага» на месте, кирки на ветер).
  const visited = new Set([key(startF)])
  const order = () => {
    const { main, side } = axesNow()
    const F0 = feetCell(bot)
    const fresh = d => !visited.has(key(F0.offset(d[0], 0, d[1])))
    // detour допустим только поперёк main: иначе шаг назад (-main) затирал обе боковые оси и запирал штрек на отход от цели.
    const sides = isPerp(detour, main) ? [detour, [-detour[0], -detour[1]]] : [side, [-side[0], -side[1]]]
    const list = skipMain > 0 ? [...sides, main] : [main, ...sides]
    const fwd = list.filter((d, i) => (d[0] || d[1]) && !(last && d[0] === -last[0] && d[1] === -last[1]) && list.findIndex(q => same(q, d)) === i)
    // Назад — последним и не больше 2 шагов (и не дальше +6 бл. от лучшего приближения): достаточно для выхода из тупика у портала,
    // но не даёт штреку рыть 48+ блоков прочь от бастиона.
    const back = [-main[0], -main[1]]
    const backOk = (back[0] || back[1]) && backSteps < 2 &&
      Math.hypot(target.x - (F0.x + back[0]), target.z - (F0.z + back[1])) <= bestDist + 6
    return (!backOk || fwd.some(d => same(d, back)) ? fwd : [...fwd, back]).filter(fresh)
  }
  // Коридор (закрытый пролёт по полу пещеры) — когда вперёд и вбок только устья: держится своего направления до породы.
  let corridorDir = null
  // W12-1a: выход из закрытой коробки под гастом — сперва вниз под линию огня (внутри клетки, не проламывая ту же стену к гасту).
  if (descendFirst > 0 && !ctl.aborted) {
    const went = await digDownInPlace(session, ctl, descendFirst, out, minY)
    if (went < descendFirst && !out.danger && !ctl.aborted) {
      delete out.downWhy
      await descend(session, ctl, descendFirst - went, toward()[0] || [1, 0], out, minY)
    }
    if (out.danger) return done(false, out.danger)
    visited.add(key(feetCell(bot)))
  }
  // W156 #2: видимая лава у забоя (заткнута lavaNav.sealOpened, тело сухо) — вместо abort всего штрека
  // боковой обход кармана: шаг вбок (перпендикулярно направлению к цели), затем возобновление к цели.
  // true = обход удался (продолжаем штрек к цели), false = обход не вышел (лавовый тупик — констатировать).
  const lavaDetour = async (why: string): Promise<boolean> => {
    const { main, side } = axesNow()
    const F0 = feetCell(bot)
    const dirs: [number, number][] = isPerp(detour, main) ? [detour, [-detour[0], -detour[1]]] : [side, [-side[0], -side[1]]]
    for (const d of dirs) {
      if (!d[0] && !d[1]) continue
      if (visited.has(key(F0.offset(d[0], 0, d[1]))) || (last && d[0] === -last[0] && d[1] === -last[1])) continue
      const r: any = await closedStep(session, ctl, d, { onOpen, goldOk, mouths: mouthSet }, out)
      if (r.danger) return false
      if (r.lava) continue
      if (r.ok) {
        detour = d; skipMain = 3; last = d; backSteps = 0
        visited.add(key(feetCell(bot)))
        return true
      }
    }
    return false
  }
  // Старт: на открытом — в толщу пола; иначе закрыть то, что видно вокруг тела.
  const a0 = around(bot, bodyOf(feetCell(bot)))
  if (a0.open.length > 3 && !(await descend(session, ctl, 3, toward()[0] || [1, 0], out, minY))) {
    if(out.danger)return done(false,out.danger)
    if (stopped()) return interrupted()
    // Вниз нельзя (обрыв за ступенью, лава, низко) — в стену рядом: шаг туда, где забой — видимая порода (не воздух).
    const { main, side } = axesNow()
    const F = feetCell(bot)
    const rock = d => [F.offset(d[0], 0, d[1]), F.offset(d[0], 1, d[1])].every(c => { const b = D.seen(bot, c); return !!b && b.boundingBox === 'block' })
    let entered = false
    for (const d of [main, side, [-side[0], -side[1]], [-main[0], -main[1]]].filter(rock)) {
      const r:any=await closedStep(session,ctl,d,{onOpen,goldOk,mouths:mouthSet},out)
      if(r.danger)return done(false,r.why)
      if(r.ok){entered=true;break}
    }
    // У наблюдаемой стены бывает открытая полка над лавой. Отсутствие безопасного спуска
    // не делает видимый твёрдый пол непроходимым. Проверяем каждую клетку и угрозы на ходу.
    if (!entered && approachWall && !ctl.aborted && !out.danger) {
      const eyes: typeof import('./perception/eyes') = require('./perception/eyes')
      const sealed: typeof import('./sealed') = require('./sealed')
      const { standable }: typeof import('./walkable') = require('./walkable')
      const hp = bot.health
      const safe = () => !ctl.aborted && bot.health >= hp && !bot.entity.isInLava && !eyes.entities(bot, { radius: 32 }).some(e =>
        FOES.test(e.name) && (e.seen && e.dist <= 24 || /^(рядом|близко)$/.test(e.heard?.band || '')))
      if (safe()) {
        for (const next of shelfApproachPath(bot, F, target)) {
          if (gameClock.now() >= deadline || !safe() || !standable({ blockAt: p => D.seen(bot, p) }, next)) break
          const dy = next.y - feetCell(bot).y
          if (!await sealed.stepMove(bot, ctl, { kind: dy > 0 ? 'up' : dy < 0 ? 'down' : 'flat', to: next }, safe)) break
          if (!feetCell(bot).equals(next)) break
          out.moved++
          out.shelfSteps = (out.shelfSteps || 0) + 1
        }
        if (ctl.aborted) return done(false, 'прервано')
        if (!safe()) {
          out.danger = 'угроза на открытом подходе к стене'
          out.unsealed += await seal(bot, bodyOf(feetCell(bot)), [], out)
          return done(false, out.danger)
        }
        if (out.shelfSteps) return done(false, 'прошёл по видимому полу к стене — новый обзор')
      }
    }
    // Ни вниз, ни в стену (площадка портала в пещере, d11-5-1) — коридором по полу к цели.
    if(!entered) {
      const r:any=await closedStep(session,ctl,main,{onOpen,goldOk,mouths:mouthSet,corridor:true,stop},out)
      if(r.danger)return done(false,r.why)
      if(r.ok){entered=true;corridorDir=main}
    }
    if (!entered) {
      // На открытом без хода в толщу — закрыться на месте (коробка из видимых проёмов), не идти поверху (d7-6-1: уступ, падение).
      if (stopped()) return interrupted()
      out.unsealed += await seal(bot, bodyOf(feetCell(bot)), [], out, null, { ctl })
      return done(false, `на открытом: ни вниз (${out.downWhy || 'ступени нет'}), ни в стену — закрылся на месте`)
    }
  } else if(!out.danger)out.unsealed += await seal(bot, bodyOf(feetCell(bot)), [], out)
  if(out.danger)return done(false,out.danger)
  let downs = 0
  for (let s = 0; s < maxSteps; s++) {
    // Тело в своём закрытом ходе: тактика не бежит из него (бег из хода 1×2 — к устьям, в пещеру: d12-5-2 Flee → лава), а бьётся
    // или закладывает проём на месте (tactics escapeRoute).
    if (stopped()) return interrupted()
    session._ndCoverUntil = gameClock.now() + 4000
    if (gameClock.now() > deadline) return done(false, 'время вышло')
    const F = feetCell(bot)
    remember()
    if (adjacent || arrivalRadius !== null) {
      const position = bot.entity.position
      if (arrivalRadius !== null && Math.hypot(target.x - position.x, target.y - position.y, target.z - position.z) <= arrivalRadius) return done(true)
      if (adjacent && target.y >= F.y && bodyOf(F).some(p => Math.abs(p.x - target.x) + Math.abs(p.y - target.y) + Math.abs(p.z - target.z) === 1)) return done(true)
      if (Math.hypot(target.x - F.x, target.z - F.z) <= (arrivalRadius ?? 3) && (target.y < F.y || target.y > F.y + 1)) {
        // Высота цели — из шаблона; ступень и её опора узнаются глазами при вскрытии.
        const d0 = axesNow().main; const k = Math.max(0, SPIRAL.findIndex(d => same(d, d0)))
        const protectsTarget = d => [F.offset(d[0], 0, d[1]), F.offset(d[0], 1, d[1]), F.offset(d[0], -1, d[1])].some(p => p.equals(target))
        let moved = false
        if (target.y < F.y) {
          const r = await D.stairStep(session, ctl, k, { careful: true, noDrop: true, early: true, bricks: STOP, throughBricks: false, only: d => !protectsTarget(d), ...stairGuard(session,ctl,out) })
          out.dug += r.dug || 0; out.placed += r.placed || 0; moved = !!r.moved
          if(r.danger)return done(false,r.why)
          if (moved) out.down++
          else out.downWhy = r.why
        } else {
          for (let i = 0; i < 4 && !moved && !ctl.aborted; i++) {
            const d = SPIRAL[(k + i) % 4]
            if (protectsTarget(d)) continue
            const r = await D.upStep(session, ctl, F.offset(d[0], 0, d[1]), { bricks: STOP })
            out.dug += r.dug || 0; moved = !!r.ok
            if (moved) out.moved++
          }
        }
        out.unsealed += await seal(bot, bodyOf(feetCell(bot)), bodyOf(F), out)
        if (!moved) return done(false, out.downWhy || 'ступень к цели не прошла')
        continue
      }
    } else if (Math.abs(target.x - F.x) <= 1 && Math.abs(target.z - F.z) <= 1) return done(true)
    if (corridorDir) {
      const rc: any = await closedStep(session, ctl, corridorDir, { onOpen, goldOk, mouths: mouthSet, corridor: true, stop }, out)
      if (out.view && stop && stop(out.view)) return done(false, 'постройка видна из коридора')
      if(rc.danger)return done(false,rc.why)
      // W156 #2: лава у забоя коридора — боковой обход кармана, коридор не прерываем.
      if (rc.lava) { if (await lavaDetour(rc.why)) { corridorDir = null; continue } return done(false, rc.why) }
      if (rc.ok) { last = corridorDir; if (!rc.corridor) corridorDir = null; continue }
      corridorDir = null
    }
    let why = null
    let stepped = false
    const main = axesNow().main
    let mainFailed = false
    for (const d of order()) {
      const r: any = await closedStep(session, ctl, d, { onOpen, goldOk, mouths: mouthSet }, out)
      if(r.danger)return done(false,r.why)
      // W156 #2: лава вскрыта у забоя — боковой обход кармана вместо abort всего штрека (abort-and-repeat).
      if (r.lava) { if (await lavaDetour(r.why)) { stepped = true; break } return done(false, r.why) }
      if (r.ok) {
        const Fn = feetCell(bot)
        visited.add(key(Fn))
        bestDist = Math.min(bestDist, Math.hypot(target.x - Fn.x, target.z - Fn.z))
        if (same(d, main)) { detour = null; skipMain = 0; backSteps = 0 }
        else if (isPerp(d, main)) { detour = d; skipMain = mainFailed ? 3 : Math.max(0, skipMain - 1); backSteps = 0 }
        else { detour = null; skipMain = 0; backSteps++ }
        last = d
        stepped = true
        break
      }
      if (same(d, main)) mainFailed = true
      why = r.why
      // Из устья видно то, что ищет вызов (stop) — ответ ему; иное увиденное (крепость при поиске бастиона) — дальше штреком.
      if (out.view && stop && stop(out.view)) return done(false, 'постройка видна из устья')
    }
    if (stepped) continue
    // Вперёд и вбок только устья — коридором по полу пещеры к цели (5 блоков за шаг), потом — под пол.
    {
      const m = axesNow().main
      const rc: any = await closedStep(session, ctl, m, { onOpen, goldOk, mouths: mouthSet, corridor: true, stop }, out)
      if(rc.danger)return done(false,rc.why)
      // W156 #2: лава у забоя — боковой обход кармана, штрек не прерываем.
      if (rc.lava) { if (await lavaDetour(rc.why)) continue; return done(false, rc.why) }
      if (rc.ok) { last = m; if (rc.corridor) corridorDir = m; continue }
      if (out.view && stop && stop(out.view)) return done(false, 'постройка видна из устья')
    }
    // Обе оси — устья или стена: под пол пещеры (по 2 ступени, до 3 раз за вызов).
    if (downs < 3 && (await descend(session, ctl, 2, toward()[0] || [1, 0], out, minY))) { if(out.danger)return done(false,out.danger);downs++;continue }
    if(out.danger)return done(false,out.danger)
    return done(false, why || 'штрек не пошёл')
  }
  return done(false, `за ${maxSteps} шагов не дошёл`)
}

// «В толщу» по видимому — замена burrow вслепую (та выбирала колонну по скрытым блокам, Codex q9): на открытом — вниз на 3 ступени
// (или вертикально в пол на 2 бл., если лестница не пошла) и закрыть ход над собой; иначе закрыть видимые проёмы вокруг тела.
async function coverHere (session, ctl, { minY = 40 }: any = {}) {
  const bot = session.bot
  if ((require('./tactics/lava-escape') as typeof import('./tactics/lava-escape')).inLava(bot)) return { ok: false, sealed: false, why: 'тело в лаве — сначала выход из жидкости' }
  if (bot.entity && bot.entity.onGround === false) return { ok: false, sealed: false, why: 'не на опоре — не копаю под собой' }
  const F0 = feetCell(bot)
  // W172 (w171-l25 s1@7.5м: ne_burrow:DIED в огне при hp=5): если стоим в блоке огня — мгновенно сбиваем его,
  // а если горим без огнестойкости при критическом хп (<=8) — не закапываемся в огне, уступаем выходу из огня!
  const feetBlock = bot.blockAt ? bot.blockAt(F0) : null
  if (feetBlock && /^(fire|soul_fire)$/.test(feetBlock.name) && typeof bot.dig === 'function') {
    try { await bot.dig(feetBlock, true) } catch {}
  }
  // W199: также сбиваем блок огня вплотную по хитбоксу (±0.35), чтобы огонь на краю клетки не рвал герметизацию.
  if (bot.blockAt && bot.entity?.position && typeof bot.dig === 'function') {
    const p0 = bot.entity.position
    for (const dx of [-0.35, 0, 0.35]) for (const dz of [-0.35, 0, 0.35]) {
      const c = p0.offset(dx, 0.05, dz).floored()
      if (c.equals(F0)) continue
      const fb = bot.blockAt(c)
      if (fb && /^(fire|soul_fire)$/.test(fb.name)) { try { await bot.dig(fb, true) } catch {} }
    }
  }
  const fireResId = bot.registry?.effectsByName?.fire_resistance?.id
  const hasFireRes = !!(fireResId != null && bot.entity?.effects && bot.entity.effects[fireResId])
  const burningNow = !!(bot.entity && (bot.entity.isOnFire || ((bot.entity.metadata?.[0] ?? 0) & 1) !== 0))
  // W172 + W180 + W195 (w194-l3 s1@77.1м: при сухом горении от фаербола без блока огня recentDryEscapeFire пропустил
  // escape_fire, а ne_burrow отказал с «тело в огне при малом хп» → открытый refuge сгорел hp 8→0!):
  // отказываем в ne_burrow ТОЛЬКО если тело всё ещё физически касается блока огня/лавы/магмы (inFireBlock);
  // при сухом горении на чистом воздухе (!inFireBlock) закрыть стены в Аду — единственный способ выжить без воды!
  const inFireBlock = (() => {
    if (!bot.blockAt || !bot.entity?.position) return false
    const p = bot.entity.position
    for (const dx of [-0.3, 0, 0.3]) for (const dz of [-0.3, 0, 0.3]) for (const dy of [-0.01, 0.05, 1.7]) {
      const b = bot.blockAt(p.offset(dx, dy, dz).floored())
      if (b && /^(fire|soul_fire|lava|flowing_lava|magma_block)$/.test(b.name || '')) return true
    }
    return false
  })()
  if (burningNow && !hasFireRes && (bot.health ?? 20) <= 12 && inFireBlock) {
    return { ok: false, sealed: false, why: 'тело в огне при малом хп — сначала выход из огня' }
  }
  const hpStart = bot.health ?? 20
  const witherId = bot.registry?.effectsByName?.wither?.id
  const hasWither = !!(witherId != null && bot.entity?.effects && bot.entity.effects[witherId])
  const closeMelee = typeof nearestCloseMelee === 'function' ? nearestCloseMelee(bot, 10) : null
  const rangedCoverThreat = closeMelee || (typeof nearestCloseMelee === 'function' ? nearestCloseMelee(bot, 24) : null)
  const closeThreatPos = rangedCoverThreat ? rangedCoverThreat.position : null
  const closeMeleeDist = closeMelee && bot.entity?.position ? closeMelee.position.distanceTo(bot.entity.position) : Infinity
  session._ndCoverUntil = gameClock.now() + 4000
  const out: any = { dug: 0, placed: 0, moved: 0, mouths: 0, gold: 0, down: 0, unsealed: 0 }
  const F = feetCell(bot)
  // W180 + W197 (w196-l3 s1@35.7м Wither Skeleton, рост 2.4 бл., hp 15→7→0 внутри ne_burrow):
  // мгновенно ставим перемычку на y+2 со стороны иссушителя И по смежным боковым граням (чтобы не обошёл по диагонали),
  // под которой он физически не может пройти к телу!
  if (closeMelee?.name === 'wither_skeleton' && closeThreatPos && !ctl.aborted) {
    const dxW = closeThreatPos.x - (F.x + 0.5), dzW = closeThreatPos.z - (F.z + 0.5)
    const sx = Math.abs(dxW) >= Math.abs(dzW) ? Math.sign(dxW) : 0
    const sz = Math.abs(dxW) < Math.abs(dzW) ? Math.sign(dzW) : 0
    const lintelOffsets: Array<[number, number]> = []
    if (sx !== 0 || sz !== 0) lintelOffsets.push([sx, sz])
    const sx2 = sx === 0 ? Math.sign(dxW) : 0
    const sz2 = sz === 0 ? Math.sign(dzW) : 0
    if (sx2 !== 0 || sz2 !== 0) lintelOffsets.push([sx2, sz2])
    for (const [lx, lz] of lintelOffsets) {
      if (ctl.aborted) break
      const lintel = F.offset(lx, 2, lz)
      const lb = D.seen(bot, lintel)
      if (lb && airish(lb) && await D.placeAt(bot, lintel, ctl)) out.placed++
    }
  }
  // W173 + W181 + W184 + W189 (w188-l25 s2@49.9м: с 0 кирок на тонкой корке soul_sand (4,54,89) ne_burrow прокопал вниз
  // 1 блок и уронил бота с y=53 в лавовое море (4,30,89)!):
  // при любом близком враге, эффекте Wither, ранении (hp<=14), отсутствии кирки или хрупкой корке soul_sand/soul_soil/gravel
  // над лавовым морем (y=34..62) НЕ копаем вниз (descend/digDownInPlace) — сразу закрываем проёмы коробкой на месте!
  const hasPickaxe = !bot.inventory || typeof bot.inventory.items !== 'function' ||
    (bot.inventory.items() || []).some((i: any) => /_pickaxe$/.test(i?.name || ''))
  const underFeet = D.seen(bot, F.offset(0, -1, 0))
  const fragileCrust = !!underFeet && /^(soul_sand|soul_soil|gravel)$/.test(underFeet.name) && F.y >= 34 && F.y <= 62
  // W204 (w203-l25 s4@14.7м: 3 зол.бл., ne_burrow на черните hp 17→0 от пиглинов; w203-l3 s3@58.9м: hp 13→0):
  // на твёрдом черните/базальте/кирпиче или под пиглинами/брутами/стрелками НЕ копаем вниз — сразу ставим мгновенную коробку boxIn!
  const hardFloor = !!underFeet && /blackstone|basalt|obsidian|nether_brick/.test(String(underFeet.name || ''))
  const rangedFoe = !!rangedCoverThreat && /^(piglin|piglin_brute|skeleton|stray|blaze|ghast)$/.test(String(rangedCoverThreat.name || ''))
  const avoidDescend = burningNow || hasWither || !!closeMelee || rangedFoe || hardFloor || hpStart <= 14 || F.y - 4 < minY || lavaBelow(bot) || onNarrowLedge(bot, F) || !hasPickaxe || fragileCrust
  if (!avoidDescend && around(bot, bodyOf(F)).open.length > 3) {
    await descend(session, ctl, 3, [1, 0], out, minY)
    if (!out.down && !out.danger && !ctl.aborted) await digDownInPlace(session, ctl, 2, out, minY)
  }
  // Два прохода закладки: стены первого прохода дают опору крыше на втором проходе.
  const isWitherClose = closeMelee?.name === 'wither_skeleton' && closeMeleeDist <= 5.0
  const isBruteClose = closeMelee?.name === 'piglin_brute' && closeMeleeDist <= 4.5
  const isGroundMelee = !!closeMelee && !/^(blaze|ghast)$/.test(String(closeMelee.name || ''))
  const blazeOrFortressDeck = closeMelee?.name === 'blaze' || rangedCoverThreat?.name === 'blaze' || !!(underFeet && /nether_brick/.test(String(underFeet.name || '')))
  // W200 + W204 (w199-l3 s4@80.7м; w203-l25 s4@14.7м на черните 17→0; w203-l3 s3 13→0):
  // на открытой палубе/черните или под пиглинами/стрелками/ифритами ставим мгновенную fortify.boxIn СРАЗУ ДО медленного seal()!
  const instantBoxNeeded = (blazeOrFortressDeck && !isGroundMelee && hpStart <= 12) ||
    ((hardFloor || rangedFoe) && !isWitherClose && !isBruteClose && (hpStart <= 16 || rangedFoe))
  if (instantBoxNeeded && !ctl.aborted && around(bot, bodyOf(feetCell(bot))).open.length >= 4) {
    try {
      const fortify: typeof import('./fortify') = require('./fortify')
      if (typeof fortify?.boxIn === 'function') {
        let bxPre = await fortify.boxIn(bot, { toward: closeThreatPos, roof: true, ctl, timeoutMs: 900, hard: false })
        // W202 (w201-l25 s3@21.1м: ступенька/ограда крепости (83,77,12) → unclosable):
        // при unclosable делаем 1..3-бл. шаг на ближайшую ровную клетку (boxSpot) и сразу ставим коробку!
        if (bxPre.unclosable && !ctl.aborted && (bot.health ?? 0) > 4) {
          try {
            const bunker: typeof import('./blaze/bunker') = require('./blaze/bunker')
            const approach: typeof import('./blaze/approach') = require('./blaze/approach')
            const curF = bot.entity?.position?.floored?.()
            const flatSpot = curF && typeof bunker?.boxSpot === 'function' ? bunker.boxSpot(bot, curF, 3) : null
            if (flatSpot && typeof approach?.walkNear === 'function') {
              await approach.walkNear(bot, ctl, flatSpot, 0, 1600)
              if (!ctl.aborted && (bot.health ?? 0) > 0) {
                bxPre = await fortify.boxIn(bot, { toward: closeThreatPos, roof: true, ctl, timeoutMs: 900, hard: false })
              }
            }
          } catch {}
        }
        if (!bxPre.sealed && !bxPre.unclosable && bxPre.plan?.length && typeof fortify.patch === 'function') {
          await fortify.patch(bot, bxPre.plan, { timeoutMs: 500 }).catch(() => 0)
        }
        const encPre = bxPre.cell && typeof fortify.enclosure === 'function' ? fortify.enclosure(bot, bxPre.cell) : { sealed: !!bxPre.sealed }
        if (encPre.sealed) {
          out.placed += bxPre.placed || 0
          out.unsealed = 0
          return {
            ok: true,
            sealed: true,
            how: 'коробка (boxIn) от огня',
            ...out,
            at: xyz(bot.entity.position)
          }
        }
        // W204: если мгновенная коробка не закрылась и уже получили урон (hp <= hpStart - 4 или hp <= 10 при просадке) —
        // выходим чисто СРАЗУ (до 2 медленных проходов seal()), чтобы отдать ход flee/щиту на живом хп!
        const hpAfterBox = bot.health ?? 20
        if (hpAfterBox <= hpStart - 4 || (hpAfterBox < hpStart && hpAfterBox <= 10)) {
          return {
            ok: false,
            sealed: false,
            danger: `коробка не встала под огнём (хп ${Math.round(hpStart)}→${Math.round(hpAfterBox)})`,
            why: `коробка не встала под огнём (хп ${Math.round(hpStart)}→${Math.round(hpAfterBox)})`,
            ...out,
            at: xyz(bot.entity.position)
          }
        }
      }
    } catch {}
  }
  const sealOpts = {
    ctl,
    hpAbort: isWitherClose
      ? Math.min(hpStart - 0.5, Math.max(8, hpStart - 2.5))
      : Math.min(hpStart - 0.5, Math.max(8, hpStart - 4)),
    ...(isGroundMelee ? { closeBlockBail: (closeMeleeDist <= 4.5 && hpStart <= 12) || isWitherClose } : {}),
    fireAbort: !hasFireRes
  }
  for (let pass = 0; pass < 2 && !ctl.aborted && !out.danger; pass++) {
    const beforePlaced = out.placed
    const rem = await seal(bot, bodyOf(feetCell(bot)), [], out, closeThreatPos, sealOpts)
    out.unsealed = rem
    if (rem === 0 || out.placed === beforePlaced) break
  }
  let a = around(bot, bodyOf(feetCell(bot)))
  let left = a.open.length + a.wet.length
  // Если на открытом/уступе коробка не закрылась, а пол безопасен — уйти на 2 бл. вниз и закрыть потолок.
  if (left > 0 && !out.down && !avoidDescend && !out.danger && !ctl.aborted) {
    if (await digDownInPlace(session, ctl, 2, out, minY)) {
      out.unsealed = await seal(bot, bodyOf(feetCell(bot)), [], out, closeThreatPos, sealOpts)
      a = around(bot, bodyOf(feetCell(bot)))
      left = a.open.length + a.wet.length
    }
  }
  // W191 + W197 + W201 (w190-l3 s2@46.7м Hoglin; w196-l3 s1@35.7м Wither Skeleton; w200-l3 s2@72.4м Magma Cube без кирки):
  // если рядом хоглин/зоглин/иссушитель/магмовый куб и коробка осталась открытой, поднимаемся столбом на 3 блока —
  // ни один из них не достаёт на +3 по Y (и столб не требует кирки для последующего выхода)!
  const towerThreat = !!closeMelee && /^(hoglin|zoglin|wither_skeleton|magma_cube)$/.test(closeMelee.name)
  const canTowerAfterDanger = !out.danger || ((closeMelee?.name === 'wither_skeleton' || closeMelee?.name === 'magma_cube') && !!out.meleeTooClose)
  if (left > 0 && towerThreat && canTowerAfterDanger && !ctl.aborted && (bot.health ?? 0) >= ((closeMelee?.name === 'wither_skeleton' || closeMelee?.name === 'magma_cube') ? 6 : 8)) {
    const curF = feetCell(bot)
    const headRoom = [2, 3, 4].every(dy => {
      const b = D.seen(bot, curF.offset(0, dy, 0))
      return !!b && airish(b)
    })
    if (headRoom) {
      const startY = Math.floor(bot.entity.position.y)
      const tu = await (require('./build') as typeof import('./build')).towerUp(bot, ctl, 3, { sneak: true }).catch(() => ({ ok: false, placed: 0 }))
      out.placed += tu?.placed || 0
      if (Math.floor(bot.entity.position.y) >= startY + 2) {
        return {
          ok: true,
          sealed: true,
          how: closeMelee.name === 'wither_skeleton' ? 'столб от иссушителя' : closeMelee.name === 'magma_cube' ? 'столб от магма-куба' : 'столб от хоглина',
          ...out,
          at: xyz(bot.entity.position)
        }
      }
    }
  }
  const roof = D.seen(bot, feetCell(bot).offset(0, 2, 0))
  const roofOpen = !!roof && (airish(roof) || LIQUID.test(roof.name))
  // W199 (w198-l25 s3@24.1м: на кирпичной палубе крепости под огнём ифритов при hp=7 ne_burrow вернул незакрытый статус → flee 7→2→DIED):
  // если на кирпичах крепости или под ифритами на малом хп (<=12) seal() не закрыл коробку (и не было мили-срыва),
  // дожимаем мгновенной коробкой fortify.boxIn (она сама ставит тыльную опору крыши на открытой палубе!).
  if ((left > 0 || roofOpen) && !out.meleeTooClose && !ctl.aborted && hpStart <= 12 && blazeOrFortressDeck) {
    try {
      const fortify: typeof import('./fortify') = require('./fortify')
      if (typeof fortify?.boxIn === 'function') {
        let bx = await fortify.boxIn(bot, { toward: closeThreatPos, roof: true, ctl, timeoutMs: 900, hard: false })
        if (bx.unclosable && !ctl.aborted && (bot.health ?? 0) > 4) {
          try {
            const bunker: typeof import('./blaze/bunker') = require('./blaze/bunker')
            const approach: typeof import('./blaze/approach') = require('./blaze/approach')
            const curF = bot.entity?.position?.floored?.()
            const flatSpot = curF && typeof bunker?.boxSpot === 'function' ? bunker.boxSpot(bot, curF, 3) : null
            if (flatSpot && typeof approach?.walkNear === 'function') {
              await approach.walkNear(bot, ctl, flatSpot, 0, 1600)
              if (!ctl.aborted && (bot.health ?? 0) > 0) {
                bx = await fortify.boxIn(bot, { toward: closeThreatPos, roof: true, ctl, timeoutMs: 900, hard: false })
              }
            }
          } catch {}
        }
        if (!bx.sealed && !bx.unclosable && bx.plan?.length && typeof fortify.patch === 'function') {
          await fortify.patch(bot, bx.plan, { timeoutMs: 500 }).catch(() => 0)
        }
        const enc = bx.cell && typeof fortify.enclosure === 'function' ? fortify.enclosure(bot, bx.cell) : { sealed: !!bx.sealed }
        if (enc.sealed) {
          out.placed += bx.placed || 0
          out.unsealed = 0
          return {
            ok: true,
            sealed: true,
            how: 'коробка (boxIn) от огня',
            ...out,
            at: xyz(bot.entity.position)
          }
        }
      }
    } catch {}
  }
  const sealed = !out.danger && left === 0 && !roofOpen
  return {
    ok: sealed,
    sealed,
    how: out.down ? 'в толщу ступенями' : 'проёмы вокруг закрыл',
    ...out,
    at: xyz(bot.entity.position),
    why: sealed ? undefined : (out.danger || (roofOpen ? 'потолок открыт' : `проёмов осталось ${left}`))
  }
}

// Ход к точке закрытым штреком отрезками (nether_tunnel вслепую: tunnelTo планирует по скрытому объёму — Codex q9).
// Защита от зацикливания в кармане и ухода прочь от цели: не более 12 отрезков, стоп при уходе > 16 бл. от лучшего приближения
// и не более 3 отрезков подряд без приближения ≥ 4 бл. к цели.
async function coveredTo (session, ctl, target, { deadline, radius = 2, maxSegs = 12, maxBubbleStops = 4, matchY = false, approachWall = false, minY }: any) {
  const bot = session.bot
  let moved = 0; let dug = 0; let placed = 0; let segs = 0; let why = null
  const p0 = bot.entity.position
  let anchor = { x: p0.x, y: p0.y, z: p0.z }
  const knownFloor = matchY && Number.isFinite(target.y)
  const distance = p => Math.hypot(target.x - p.x, knownFloor ? target.y - p.y : 0, target.z - p.z)
  let bestDist = distance(p0)
  let bubbleStops = 0
  let noProgressSegs = 0
  const explicitMinY = Number.isFinite(minY) ? Math.floor(minY) : undefined
  while (!ctl.aborted && gameClock.now() < deadline && segs < maxSegs) {
    // W187 (#944): minY передаётся явно (только portal enter, где нельзя падать ниже рамы),
    // а bastion/run-approach и nether_tunnel (matchY:true к крыше y=66..79) сохраняют свободу спуска до y=40!
    const c: any = await closedBore(session, ctl, target, { deadline: Math.min(deadline, gameClock.now() + 60000), maxSteps: 48, approachWall, ...(knownFloor ? { arrivalRadius: radius + 1 } : {}), ...(explicitMinY !== undefined ? { minY: explicitMinY } : {}) })
    segs++; moved += c.moved; dug += c.dug; placed += c.placed
    const p = bot.entity.position
    const dist = distance(p)
    if ((!knownFloor && c.ok) || dist <= radius + 1) return { ok: true, segs, moved, dug, placed, why: undefined as string | undefined, at: xyz(p) }
    why = c.why
    if (c.danger) return { ok: false, danger: true, segs, moved, dug, placed, why: why || c.danger, at: xyz(p) }
    if (!c.moved) return { ok: false, stalled: true, segs, moved, dug, placed, why: why || 'штрек не сдвинулся', at: xyz(p) }
    if (dist > bestDist + 16) {
      return { ok: false, stalled: true, drifted: true, segs, moved, dug, placed, why: `ушёл от цели (${Math.round(dist)} > ${Math.round(bestDist)} бл.)`, at: xyz(p) }
    }
    const fromAnchor = Math.hypot(p.x - anchor.x, p.y - anchor.y, p.z - anchor.z)
    if (dist <= bestDist - 4) {
      anchor = { x: p.x, y: p.y, z: p.z }
      bestDist = dist
      bubbleStops = 0
      noProgressSegs = 0
    } else {
      noProgressSegs++
      if (fromAnchor <= 4) {
        bubbleStops++
        if (bubbleStops >= maxBubbleStops) {
          return { ok: false, stalled: true, segs, moved, dug, placed, why: `зацикливание в кармане (${bubbleStops} отрезков без приближения к цели)`, at: xyz(p) }
        }
      } else {
        anchor = { x: p.x, y: p.y, z: p.z }
        bubbleStops = 0
      }
      if (noProgressSegs >= 3) {
        return { ok: false, stalled: true, segs, moved, dug, placed, why: `нет приближения к цели (${noProgressSegs} отрезков, осталось ${Math.round(dist)} бл.)`, at: xyz(p) }
      }
    }
  }
  const stalled = segs >= maxSegs
  return { ok: false, ...(stalled ? { stalled: true } : {}), segs, moved, dug, placed, why: why || (stalled ? `лимит отрезков (${maxSegs}) без выхода к цели` : ctl.aborted ? 'прервано' : 'время вышло'), at: xyz(bot.entity.position) }
}

const blind = () => process.env.ND_NE_COVER !== '0' && (require('./perception/knowledge') as typeof import('./perception/knowledge')).level() !== 'scan'

export { closedBore, closedStep, around, seal, descend, coverHere, coveredTo, blind, safeStairDir, onNarrowLedge, piglinsNearHonest, mouthThreat }

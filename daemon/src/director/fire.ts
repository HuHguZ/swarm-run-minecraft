'use strict'
// Директор: вон из лавы и огня — вода из ведра под ноги или безопасные шаги к клетке без огня.
import * as gameClock from '../game-clock'
import { sleep } from './situation'

// Итог escapeFire: status — done / interrupted / failed, detail — отчёт ветки (how, escaped, nether, поля навыка спасения).
interface FireEscape { status: string; detail: Record<string, any> }
export async function escapeFire (session, ctl: any = null): Promise<FireEscape> {
  const bot = session.bot
  ctl ||= (require('../reflex-lock') as typeof import('../reflex-lock')).owner(session)?.ctl || { aborted: false, onAbort: [] }
  const rescue: typeof import('../tactics/lava-escape') = require('../tactics/lava-escape')
  if (rescue.inLava(bot)) {
    const air = (require('../combat/emergency-escape') as typeof import('../combat/emergency-escape')).createEmergencyEscape(bot)
    const capabilities = air.snapshot()
    for (const kind of ['flight', 'pearl'] as const) {
      if (ctl.aborted) return { status: 'interrupted', detail: { how: 'lava rescue interrupted' } }
      if (!capabilities[kind === 'flight' ? 'flightReady' : 'pearlReady']) continue
      const result = await air.run(ctl, kind)
      if (result.ok && !rescue.inLava(bot)) return { status: 'done', detail: { how: kind, ...result } }
    }
    const kit: typeof import('../fightkit') = require('../fightkit')
    const options = rescue.lavaCapabilities(session)
    if (!kit.hasEffect(bot, 'fire_resistance') && options.potion) await rescue.drinkFireResistance(session, ctl)
    if (kit.hasEffect(bot, 'fire_resistance') || options.climb) {
      const result = await rescue.climbFromLava(session, ctl)
      return { status: result.ok ? 'done' : ctl.aborted ? 'interrupted' : 'failed', detail: result }
    }
    const result = await (require('../unstuck') as typeof import('../unstuck')).RUNGS.swimOutLava({ bot, session: session, ctl, sleep })
    const escaped = !rescue.inLava(bot) && bot.entity.onGround
    return { status: escaped ? 'done' : ctl.aborted ? 'interrupted' : 'failed', detail: { ...result, escaped } }
  }
  const nether = /nether/.test(String((bot.game && bot.game.dimension) || ''))
  const bucket = nether ? null : bot.inventory.items().find(i => i.name === 'water_bucket')
  if (bucket) {
    const locks: typeof import('../reflex-lock') = require('../reflex-lock')
    const water: typeof import('../cast/bucket') = require('../cast/bucket')
    const { levelOf }: typeof import('../cast/base') = require('../cast/base')
    const kit: typeof import('../fightkit') = require('../fightkit')
    const live = () => !ctl.aborted && locks.allowed(session)
    const full = () => bot.inventory.items().filter(i => i.name === 'water_bucket').reduce((sum, i) => sum + i.count, 0)
    let extinguished = false, recovered = false
    try {
      if (!live()) return { status: 'interrupted', detail: { how: 'тушение прервано' } }
      await bot.equip(bucket, 'hand')
      if (!live()) return { status: 'interrupted', detail: { how: 'тушение прервано' } }
      await bot.look(bot.entity.yaw, -Math.PI / 2, true)
      const cell = water.landing(bot, bot.entity.position.offset(0, -1, 0))?.cell
      if (!cell || !live() || bot.heldItem?.name !== 'water_bucket') return { status: ctl.aborted ? 'interrupted' : 'failed', detail: { how: 'нет грани для воды' } }
      const source = () => { const b = bot.blockAt(cell); return b?.name === 'water' && levelOf(b) === 0 }
      const foreign = !bot.blockAt(cell) || source(), before = full(), until = gameClock.now() + 600
      let own = false, wet = false
      bot.activateItem()
      while (live() && gameClock.now() < until) {
        own ||= !foreign && source() && full() < before
        wet ||= (require('../movement/water') as typeof import('../movement/water')).inWater(bot)
        extinguished = wet && !kit.onFire(bot) && !(require('../pvp/lava-exit') as typeof import('../pvp/lava-exit')).burnContact(bot)
        if (extinguished && (foreign || own)) break
        await sleep(40)
      }
      if (extinguished && own && live()) recovered = await (require('../obsidian') as typeof import('../obsidian')).scoopWater(bot, cell, ctl)
    } catch {}
    return { status: ctl.aborted ? 'interrupted' : extinguished ? 'done' : 'failed', detail: { how: 'вода из ведра', extinguished, recovered } }
  }
  // Без лавы и ведра бег огонь не тушит (горит 8 с): уйти можно только из клетки огня, и только безопасным шагом. Раньше —
  // спринт с прыжком 1.2 с вслепую к «ближайшей клетке с полом» (часто своей же) — с моста или платформы в пустоту и лаву
  // под огнём ифрита (S4c 07.10, замечание проверки г; звали директор «горю», тактика Flee и укрытие).
  const me = bot.entity.position.floored()
  const { HURTS, stepSafe, keyDir }: typeof import('../moves') = require('../moves')
  const hot = v => HURTS.has(bot.blockAt(v)?.name || '')
  const fiery = c => [c.offset(0, -1, 0), c, c.offset(0, 1, 0)].some(hot)
  // Огонь жжёт, когда его клетку задевает хитбокс 0.6×1.8, а не только клетка под ногами: у горящей травы бот 9 раз ответил
  // «не в огне» с одной клетки и сгорел, хп 17 → 0 за 18 игр. с (s8-f3-15, проверка S4c 07.10).
  // W203 (w202-l25 s1@9.4м: 15× escape_fire вернул «не в огне» за 0.0с на (-33,59,-68) при огне на (-33,60,-68) dy=+1.0!):
  // проверяем полный хитбокс [-0.35, 0, 0.35] × [-0.01, 0.05, 0.5, 1.0, 1.7], а в Аду при горящей сущности (isOnFire)
  // также сбиваем любой смежный блок fire|soul_fire в 3×2×3 до возврата «не в огне»!
  const touching = () => {
    const p = bot.entity.position
    return [-0.35, 0, 0.35].some(dx => [-0.35, 0, 0.35].some(dz => [-0.01, 0.05, 0.5, 1.0, 1.7].some(dy => hot(p.offset(dx, dy, dz).floored()))))
  }
  const isFireBlock = (b: any) => !!b && (b.name === 'fire' || b.name === 'soul_fire')
  const hasTouchingFireBlock = (): boolean => {
    const p = bot.entity.position
    return [-0.35, 0, 0.35].some(dx => [-0.35, 0, 0.35].some(dz => [-0.01, 0.05, 0.5, 1.0, 1.7].some(dy => isFireBlock(bot.blockAt(p.offset(dx, dy, dz).floored())))))
  }
  const entityBurningNow = !!(bot.entity?.isOnFire || (bot.entity as any)?.onFire || (bot as any).isOnFire || (((bot.entity as any)?.metadata?.[0] ?? 0) & 0x01))
  const hasAdjacentNetherFire = (): boolean => {
    if (!nether || !entityBurningNow) return false
    const base = bot.entity.position.floored()
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) for (const dy of [-1, 0, 1]) {
      if (isFireBlock(bot.blockAt(base.offset(dx, dy, dz)))) return true
    }
    return false
  }
  if (!touching() && !hasAdjacentNetherFire()) return { status: 'done', detail: { how: 'не в огне — бег огонь не тушит', ...(nether ? { nether: true } : {}) } }
  const punchTouchingFire = async (): Promise<number> => {
    if (typeof bot.dig !== 'function' || ctl.aborted) return 0
    const seen = new Set<string>()
    const targets: Array<{ b: any; d2: number }> = []
    const p = bot.entity.position
    const base = p.floored()
    const probe = (v: any) => {
      const f = v.floored()
      const k = `${f.x},${f.y},${f.z}`
      if (seen.has(k)) return
      seen.add(k)
      const b = bot.blockAt(f)
      if (isFireBlock(b)) {
        const dx = (f.x + 0.5) - p.x, dy = (f.y + 0.5) - (p.y + 0.5), dz = (f.z + 0.5) - p.z
        targets.push({ b, d2: dx * dx + dy * dy + dz * dz })
      }
    }
    // W194 + W200 + W206 (w199-l25 s1@12.1м; w205-l3 s1@53.9м): проверяем полный 3×3×3 объём вокруг ног/под ногами (dy=-1..+1)
    // и углы хитбокса ±0.35 (ближайшие первыми), и сбиваем ВСЕ касающиеся/смежные fire|soul_fire за 0 тиков без смены предмета в руке!
    for (const dx of [-0.35, 0, 0.35]) for (const dz of [-0.35, 0, 0.35]) for (const dy of [-0.01, 0.05, 1.0, 1.7]) probe(p.offset(dx, dy, dz))
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) for (const dy of [-1, 0, 1]) probe(base.offset(dx, dy, dz))
    targets.sort((a, b) => a.d2 - b.d2)
    let dug = 0
    for (const { b: fb, d2 } of targets) {
      if (ctl.aborted) break
      if (!touching() && d2 > (entityBurningNow ? 2.25 : 1.25)) break
      try {
        if (typeof bot.lookAt === 'function' && fb.position) {
          try { await bot.lookAt(fb.position.offset(0.5, 0.25, 0.5), true) } catch {}
        }
        await Promise.race([
          Promise.resolve(bot.dig(fb, true)).then(() => { dug++ }).catch(() => {}),
          sleep(250)
        ])
      } catch {}
    }
    return dug
  }
  // W200: в Аду (без ведра) при касании блока fire/soul_fire тушим его рукой МГНОВЕННО (0 тиков) ДО 1.2–2.4с safe-step/retreat!
  let extinguishedFire = 0
  let plan: string | null = null
  if (nether && typeof bot.dig === 'function' && !ctl.aborted && (hasTouchingFireBlock() || hasAdjacentNetherFire())) {
    extinguishedFire = await punchTouchingFire()
    if (extinguishedFire > 0) plan = 'punch-fire'
    if (!touching()) {
      return {
        status: ctl.aborted ? 'interrupted' : 'done',
        detail: {
          how: 'потушил огонь рукой',
          escaped: true,
          plan: 'punch-fire',
          extinguishedFire,
          nether: true
        }
      }
    }
  }
  let best = null
  for (let dx = -3; dx <= 3; dx++) {
    for (let dz = -3; dz <= 3; dz++) {
      for (const dy of [0, 1, -1]) {
        const c = me.offset(dx, dy, dz)
        const b = bot.blockAt(c)
        const head = bot.blockAt(c.offset(0, 1, 0))
        const f = bot.blockAt(c.offset(0, -1, 0))
        // W194: проверяем свободу головы (head.boundingBox === 'empty'), иначе safe-step упирается в 1-блочную щель на 1200мс!
        if (!b || !head || !f || (dx === 0 && dz === 0) || fiery(c) || b.boundingBox !== 'empty' || head.boundingBox !== 'empty' || f.boundingBox !== 'block') continue
        // Трава горит и огонь ползёт: клетка рядом с огнём хуже на 1.5 блока пути.
        const dd = Math.hypot(dx, dz) + 1.5 * [[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([x, z]) => fiery(c.offset(x, 0, z))).length
        if (best && dd >= best.dd) continue
        const toward = c.offset(.5, 0, .5).minus(bot.entity.position), distance = Math.hypot(toward.x, toward.z)
        // A diagonal can leave the first guarded step inside the same magma cell.
        if (distance && stepSafe(bot, { x: toward.x / distance, z: toward.z / distance })) best = { c, dd }
      }
    }
  }
  if (best) {
    plan = 'safe-step'
    const startPos = bot.entity.position.clone()
    const tStart = gameClock.now()
    try { await bot.lookAt(best.c.offset(0.5, 1, 0.5), true) } catch {}
    const until = tStart + 1200
    while (gameClock.now() < until && !ctl.aborted && !(bot.entity.position.floored().equals(best.c) && !touching())) {
      const canForward = stepSafe(bot, keyDir(bot, 'forward'))
      bot.setControlState('forward', canForward)
      bot.setControlState('jump', best.c.y > me.y && !!bot.entity.onGround)
      await sleep(50)
      // W194 (w193-l3 s1@103.2м): если safe-step за 400мс не сдвинул тело (застрял в углу/stepSafe=false), не горим 1200мс впустую.
      if (gameClock.now() - tStart >= 400 && bot.entity.position.distanceTo(startPos) < 0.25) break
    }
    bot.clearControlStates()
  }
  if (!ctl.aborted && touching()) {
    // W127/24: безопасной клетки в ±3 нет (или safe-step застрял) — отход по 8 направлениям туда, где огня меньше.
    let retreat = null
    const curMe = bot.entity.position.floored()
    for (let a = 0; a < 8; a++) {
      const dir = { x: Math.cos(a * Math.PI / 4), z: Math.sin(a * Math.PI / 4) }
      if (!stepSafe(bot, dir)) continue
      const ahead = [1, 2, 3].reduce((n, k) => n + (fiery(curMe.offset(dir.x * k, 0, dir.z * k).floored()) ? 1 : 0), 0)
      const sc = (fiery(curMe.offset(-dir.x, 0, -dir.z).floored()) ? 2 : 0) - ahead
      if (!retreat || sc > retreat.sc) retreat = { dir, sc }
    }
    if (retreat) {
      plan = 'retreat'
      console.log(`[fire] нет безопасной клетки в ±3 — отход от огня (огня впереди ${retreat.sc})`)
      const startRet = bot.entity.position.clone()
      const tRet = gameClock.now()
      const tc = curMe.offset(retreat.dir.x * 2, 0, retreat.dir.z * 2).floored()
      try { await bot.lookAt(tc.offset(0.5, 1, 0.5), true) } catch {}
      const until = tRet + 1200
      while (gameClock.now() < until && !ctl.aborted && touching()) {
        bot.setControlState('forward', stepSafe(bot, keyDir(bot, 'forward')))
        bot.setControlState('jump', false)
        await sleep(50)
        if (gameClock.now() - tRet >= 450 && bot.entity.position.distanceTo(startRet) < 0.25) break
      }
      bot.clearControlStates()
    }
  }
  if (!ctl.aborted && touching()) {
    // W194 (w193-l3 s1@103.2м): если шаги не вывели из блока огня — тушим сам блок огня рукой (0 тиков, без смены предмета)!
    const dug2 = await punchTouchingFire()
    extinguishedFire += dug2
    if (dug2 > 0) plan = 'punch-fire'
  }
  if (!ctl.aborted && touching()) {
    // W194 + W206 (w205-l3 s1@53.9м на (13,74,2) при hp=1): если огонь остался (magma_block / край уступа / стена вровень),
    // делаем проверенный 1-блочный шаг на соседнюю клетку (кардиналы + диагонали, включая шаг вверх на +1 при свободном потолке)
    // с твёрдым негорящим полом и свободным проёмом 1×2.
    const curMe = bot.entity.position.floored()
    const headAboveEmpty = bot.blockAt(curMe.offset(0, 2, 0))?.boundingBox === 'empty'
    let stepTarget = null
    const dirs: Array<[number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]
    for (const [dx, dz] of dirs) {
      for (const dy of [0, 1, -1]) {
        if (dy === 1 && !headAboveEmpty) continue
        const c = curMe.offset(dx, dy, dz)
        const b = bot.blockAt(c), head = bot.blockAt(c.offset(0, 1, 0)), f = bot.blockAt(c.offset(0, -1, 0))
        if (!b || !head || !f || fiery(c) || b.boundingBox !== 'empty' || head.boundingBox !== 'empty' || f.boundingBox !== 'block' || HURTS.has(f.name || '')) continue
        stepTarget = c
        break
      }
      if (stepTarget) break
    }
    if (stepTarget) {
      plan = 'cardinal-step'
      try { await bot.lookAt(stepTarget.offset(0.5, 1, 0.5), true) } catch {}
      const until = gameClock.now() + 700
      while (gameClock.now() < until && !ctl.aborted && touching()) {
        bot.setControlState('forward', true)
        bot.setControlState('jump', stepTarget.y > bot.entity.position.floored().y && !!bot.entity.onGround)
        await sleep(50)
      }
      bot.clearControlStates()
    }
  }
  const escaped = !touching()
  return {
    status: ctl.aborted ? 'interrupted' : escaped ? 'done' : 'failed',
    detail: {
      how: escaped ? (extinguishedFire > 0 && plan === 'punch-fire' ? 'потушил огонь рукой' : 'вышел из огня') : 'некуда',
      escaped,
      plan,
      ...(extinguishedFire > 0 ? { extinguishedFire } : {}),
      ...(nether ? { nether: true } : {})
    }
  }
}

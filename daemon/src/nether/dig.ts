'use strict'
import * as gameClock from '../game-clock'
import * as lavaNav from '../lava-nav'
import { goals } from 'mineflayer-pathfinder'
import { xyz, stuckGuard, unstick, gotoPath } from '../movement'
import { placeBlockAt, withTimeout } from '../build'
import { equipBestTool, missingHarvestTool } from '../items'
import { PORTAL_EMPTY, REACH, eyes, centre, sameCell } from './shape'

// ---------------------------------------------------------------- doing it

function sleep (ms, ctl?: any) {
  return new Promise<any>(resolve => {
    const t = gameClock.setTimeout(resolve, ms)
    if (ctl) ctl.onAbort.push(() => { gameClock.clearTimeout(t); resolve(undefined) })
  })
}

async function walkNear (session, ctl, target, range = 1, budgetMs?: number) {
  const bot = session.bot
  if (bot.entity.position.distanceTo(target.offset(0.5, 0, 0.5)) <= range + 0.5) return { ok: true, walked: false }
  // W182 + W184 (w181-l3 s1@39.4м, w183-l25 s1@1.8м y=69→45→24 lava):
  // в Аду зажимаем maxDropDown<=2, выключаем паркур/спринт/столбы 1x1, ставим Y-floor guard и НЕ зовём unstick() на обрыве!
  const mov = bot.pathfinder?.movements
  const worldName = (() => {
    try { return (require('../worlds') as typeof import('../worlds')).worldOf(bot) } catch {}
    const d = String(bot?.game?.dimension || '')
    return d.includes('nether') ? 'the_nether' : d
  })()
  const inNether = worldName === 'the_nether'
  const clampNether = !!mov && inNether
  let movClamped = false
  const prevDrop = clampNether ? mov.maxDropDown : undefined
  const prevParkour = clampNether ? mov.allowParkour : undefined
  const prevSprint = clampNether ? mov.allowSprinting : undefined
  const prevTowers = clampNether ? mov.allow1by1towers : undefined
  let guard: any = null
  let path: any = null
  let floorTickAttached = false
  const minFloorY = inNether ? Math.min(Math.floor(bot.entity.position.y), Math.floor(target.y)) - 6 : -Infinity
  let dropAborted = false
  let rejectFloor: ((e: Error) => void) | null = null
  const onFloorTick = () => {
    if (!dropAborted && bot.entity?.position && bot.entity.position.y < minFloorY) {
      dropAborted = true
      try { bot.pathfinder?.setGoal?.(null) } catch {}
      path?.cancel?.()
      rejectFloor?.(new Error(`подход к порталу ушёл ниже порога (y=${Math.floor(bot.entity.position.y)} < ${minFloorY})`))
    }
  }
  try {
    if (clampNether) {
      if (typeof mov.maxDropDown === 'number') mov.maxDropDown = Math.min(mov.maxDropDown, 2)
      else mov.maxDropDown = 2
      mov.allowParkour = false
      mov.allowSprinting = false
      mov.allow1by1towers = false
      movClamped = true
    }
    guard = stuckGuard(bot, ctl)
    path = gotoPath(bot, new goals.GoalNear(target.x, target.y, target.z, range))
    const floorWatch = inNether && typeof bot.on === 'function'
      ? new Promise<never>((_res, rej) => { rejectFloor = rej })
      : null
    if (floorWatch) { bot.on('physicsTick', onFloorTick); floorTickAttached = true }
    const walking = Promise.race([
      path,
      guard.promise,
      ...(floorWatch ? [floorWatch] : [])
    ])
    if (budgetMs === undefined) await walking
    else await withTimeout(walking, Math.max(1, budgetMs), 'исчерпан бюджет подхода к порогу')
    if (bot.entity.position.distanceTo(target.offset(0.5, 0, 0.5)) > range + 0.5) return { ok: false, walked: true, error: 'pathfinder не дошёл к цели' }
    return { ok: true, walked: true }
  } catch (e) {
    path?.cancel?.()
    try { bot.pathfinder.setGoal(null) } catch {}
    if (!inNether && !ctl.aborted && e.message !== 'исчерпан бюджет подхода к порогу') await unstick(bot)
    return { ok: false, walked: true, error: e.message }
  } finally {
    if (floorTickAttached && typeof bot.removeListener === 'function') bot.removeListener('physicsTick', onFloorTick)
    path?.cancel?.()
    guard?.stop?.()
    if (movClamped && mov) {
      if (prevDrop !== undefined) mov.maxDropDown = prevDrop; else delete mov.maxDropDown
      if (prevParkour !== undefined) mov.allowParkour = prevParkour; else delete mov.allowParkour
      if (prevSprint !== undefined) mov.allowSprinting = prevSprint; else delete mov.allowSprinting
      if (prevTowers !== undefined) mov.allow1by1towers = prevTowers; else delete mov.allow1by1towers
    }
  }
}

// The server refuses a dig or a placement past the interaction range (4.5 on
// 1.21), and every refusal is silent — the block simply stays. A site chosen
// four blocks away can have a far corner seven blocks off, so the body walks to
// whatever it is about to touch instead of reaching for it.
async function inReach (session, ctl, cell) {
  const bot = session.bot
  if (eyes(bot).distanceTo(centre(cell)) <= REACH) return true
  await walkNear(session, ctl, cell, 2)
  return eyes(bot).distanceTo(centre(cell)) <= REACH + 0.5
}

async function clearCells (session, ctl, cells, avoidGold?: (block: any) => boolean) {
  const bot = session.bot
  let dug = 0
  const pending = cells.slice()
  while (pending.length) {
    if (ctl.aborted) return { dug, stopped: 'прервано' }
    let next = 0
    if (process.env.ND_FRAME_FRONTIER !== '0') {
      // Top-down remains the preference, but an opaque upper/far cell may be
      // exposed only by another cell in this same approved clearing list.
      // Never enlarge that list or swing through the occluding block.
      for (const c of pending) {
        const b = bot.blockAt(c)
        if (!b) return { dug, stopped: `клетка ${c.x},${c.y},${c.z} не прогружена` }
        if (/water|lava/.test(b.name)) return { dug, stopped: `${b.name} внутри рамы — сначала заделать источник` }
      }
      const visible = pending.findIndex(c => {
        const b = bot.blockAt(c)
        return !PORTAL_EMPTY.test(b.name) && eyes(bot).distanceTo(centre(c)) <= REACH && (require('../sight') as typeof import('../sight')).seesBlock(bot, b)
      })
      if (visible >= 0) next = visible
    }
    const c = pending.splice(next, 1)[0]
    const b = bot.blockAt(c)
    if (!b) return { dug, stopped: `клетка ${c.x},${c.y},${c.z} не прогружена` }
    if (PORTAL_EMPTY.test(b.name)) continue
    if (/water|lava/.test(b.name)) return { dug, stopped: `${b.name} внутри рамы — сначала заделать источник` }
    if (!(await inReach(session, ctl, c))) return { dug, stopped: `до ${b.name} на ${c.x},${c.y},${c.z} не дотянуться` }
    if (!(require('../sight') as typeof import('../sight')).seesBlock(bot, b)) return { dug, stopped: `${b.name} не виден в прицеле` }
    const problem = missingHarvestTool(bot, b, session.mcData)
    const byHand = problem && (b.hardness ?? 99) >= 0 && (b.hardness ?? 99) <= 2 && !/obsidian|bedrock|portal/.test(b.name)
    if (problem && !byHand) return { dug, stopped: problem }
    try {
      await equipBestTool(bot, b)
      // Во время смены инструмента мог появиться звук или открыться обзор на пиглина.
      if (avoidGold?.(b)) return { dug, stopped: `${b.name} в забое (пиглины рядом)` }
      // 20s and not 8: the same wrapper mining.js uses. Nothing here is
      // obsidian, but gravel refilling the slot and a dropped swing both cost
      // whole seconds, and a wrapper that fires early leaves a half-cleared hole.
      await withTimeout(bot.dig(b), 20000, `${b.name} не ломается`)
      dug++
      await sleep(120, ctl)
      const after = bot.blockAt(c)
      if (!after || !PORTAL_EMPTY.test(after.name)) return { dug, stopped: `${b.name} остался на ${c.x},${c.y},${c.z} после копки` }
    } catch (e) {
      return { dug, stopped: `${b.name} на ${c.x},${c.y},${c.z}: ${e.message}` }
    }
  }
  return { dug }
}

// Штрек по Аду к точке — когда ногами не пройти. pathfinder в Аду встаёт у
// лавовых озёр и обрывов («путь длиной 0», try-nether-trip 2026-09-25: разведка
// крепости простояла на 205,84,112 восемь взглядов подряд), а netherrack
// (твёрдость 0.4) кирка берёт за доли секунды — так ходят и спидраннеры.
// Шаг — две клетки в сторону цели по большей оси (не вышло — по меньшей); с
// minY — ступенькой вниз, пока выше. Клетку с лавой (или лавой рядом, или
// лавой под полом) не трогаем: эта ось закрыта. Пустоту под ногами
// закладываем блоком. Кирпич крепости в забое — готовый ответ разведке.
// Ответ в форме endportal.tunnelUnder: { ok, dug, moved, placed, lava, why, bricks }.
const HEAT = /lava|water/
const BRICK = /^nether_brick/
const BORE_GOLD = /^(nether_gold_ore|gilded_blackstone|gold_block|raw_gold_block|gold_ore|deepslate_gold_ore)$/
async function bore (session, ctl, target, { deadline = gameClock.now() + 60000, maxSteps = 24, minY = null, maxY = null, throughBricks = false }: any = {}) {
  const bot = session.bot
  const mcData = session.mcData
  const bruteMemory = process.env.ND_BRUTE_MEMORY === '1' ? (require('../brute-memory') as typeof import('../brute-memory')) : null
  let dug = 0
  let moved = 0
  let placed = 0
  let lava = 0
  const D: typeof import('../endportal-descent') = require('../endportal-descent')
  // Честное восприятие (AGENTS.md): проверяем только видимую грань/клетку (без рентгена скрытой лавы за сплошной стеной).
  // В лёгких юнит-тестах без bot.registry/world.getColumn падаем на bot.blockAt (как perception/eyes.knownEntities).
  const readSeen = p => (bot.registry && bot.game && bot.world?.getColumn) ? D.seen(bot, p) : bot.blockAt(p)
  const hot = c => {
    const self = bot.blockAt(c)
    if (!self) return 'непрогруженный мир'
    if (HEAT.test(self.name)) return self.name
    for (const n of [c.offset(1, 0, 0), c.offset(-1, 0, 0), c.offset(0, 0, 1), c.offset(0, 0, -1), c.offset(0, 1, 0), c.offset(0, -1, 0)]) {
      const b = readSeen(n)
      if (b && HEAT.test(b.name)) return b.name
    }
    return null
  }
  // W15-3a: немедленная проверка и затыкание вскрытой лавы у забоя/пола/потолка (в т.ч. когда lavaNav выкл.).
  const sealExposedLava = async (faceCells: any[], selfPos: any) => {
    const wet: any[] = []
    const seenKeys = new Set<string>()
    const add = (p: any, direct: boolean) => {
      const k = `${p.x},${p.y},${p.z}`
      if (seenKeys.has(k)) return
      seenKeys.add(k)
      const b = direct ? bot.blockAt(p) : readSeen(p)
      if (b && /lava/.test(b.name)) wet.push(p)
    }
    for (const c of faceCells) {
      add(c, true)
      for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]]) {
        const n = c.offset(dx, dy, dz)
        if (n.x === selfPos.x && n.z === selfPos.z && (n.y === selfPos.y || n.y === selfPos.y + 1)) continue
        add(n, false)
      }
    }
    if (!wet.length) return false
    lava++
    if (lavaNav.on(session)) {
      await lavaNav.sealOpened(session, ctl, faceCells).catch(() => false)
      lavaNav.rewind(session)
    }
    for (const p of [...wet, ...faceCells]) {
      if (ctl.aborted) break
      const curB = bot.blockAt(p)
      if (!curB || (curB.boundingBox === 'block' && !/lava/.test(curB.name))) continue
      const put = await placeBlockAt(bot, p, { steady: true, honest: true, timeoutMs: 1200 }).catch(() => ({ ok: false }))
      if (put && put.ok) placed++
    }
    return true
  }
  const ghastVisible = () => {
    try {
      return (require('../perception/eyes') as typeof import('../perception/eyes')).entities(bot, { radius: 64, rememberMs: 0, hearMs: 0 })
        .some(e => e.seen && e.name === 'ghast')
    } catch { return false }
  }
  const out = (ok, extra: any = {}) => ({ ok, dug, moved, placed, lava: lava || undefined, at: xyz(bot.entity.position), ...extra })
  const bruteStep = async p => {
    if (!bruteMemory) return null
    bruteMemory.observe(bot, true)
    if (!bruteMemory.riskNear(bot, p).count) return null
    // Open manual stairs cannot spend eight seconds waiting in melee range.
    // Compare a closed detour with the finite price of proceeding exposed.
    return (require('../brute-shelter') as typeof import('../brute-shelter')).ensureShelterExit(session, ctl, p, { exposed: true, exit: p })
  }
  const settle = async c => {
    // dig() рисует local air раньше сервера. Видимый падающий блок ещё может
    // заполнить клетку; дождаться оседания и перечитать, не шагать в прогноз.
    while (true) {
      if (ctl.aborted) return 'прервано'
      if (gameClock.now() >= deadline) return 'время вышло'
      const heat = hot(c)
      if (heat) { if (/lava/.test(heat)) lava++; return `у забоя ${heat}` }
      if (bot.blockAt(c)?.boundingBox !== 'empty' || !(require('../perception/eyes') as typeof import('../perception/eyes')).entities(bot, { radius: REACH + 1 }).some(e =>
        e.seen && e.name === 'falling_block' && e.pos && Math.floor(e.pos.x) === c.x && Math.floor(e.pos.z) === c.z && e.pos.y >= c.y)) return null
      await sleep(50, ctl)
    }
  }
  try { bot.pathfinder.setGoal(null) } catch {}
  for (let s = 0; s < maxSteps; s++) {
    if (ctl.aborted) return out(false, { why: 'прервано' })
    if (gameClock.now() > deadline) return out(false, { why: 'время вышло' })
    if (bruteMemory) {
      bruteMemory.observe(bot)
      // Manual stairs bypass A*: do not drill out of a guarded shelter before evaluating its exit.
      const exit = await (require('../brute-shelter') as typeof import('../brute-shelter')).ensureShelterExit(session, ctl, target)
      if (exit) return out(false, { why: exit.stopped || 'память брута: выход переоценён', bruteExit: exit })
      if (ctl.aborted) return out(false, { why: 'прервано' })
    }
    const f = bot.entity.position.floored()
    // On a low collision floor (soul sand), floored feet name the support
    // itself. Start the tunnel above its actual top instead of digging it out.
    const support = (require('../navigation/geometry') as typeof import('../navigation/geometry')).supportAt(bot, bot.entity.position, .04)
    if (support) f.y = Math.ceil(support.top)
    const ddx = target.x - f.x
    const ddz = target.z - f.z
    if (Math.abs(ddx) <= 1 && Math.abs(ddz) <= 1) return out(true)
    const axes = Math.abs(ddx) >= Math.abs(ddz)
      ? [[Math.sign(ddx), 0], [0, Math.sign(ddz)]]
      : [[0, Math.sign(ddz)], [Math.sign(ddx), 0]]
    // Ступенькой вниз, пока выше minY; вверх — пока ниже maxY (дорога домой
    // к порталу на y=116 из крепости на y=47).
    const dys = minY !== null && f.y > minY ? [-1, 0] : maxY !== null && f.y < maxY ? [1, 0] : [0]
    if (bruteMemory) {
      // Finite price, no hidden block/entity scan. Ties preserve the previous order.
      const cost = ([sx, sz]: number[]) => Math.min(...dys.map(dy => bruteMemory.penalty(bot, f.offset(sx, dy, sz))))
      axes.sort((a, b) => cost(a) - cost(b))
    }
    let stepped = false
    let why = null
    // W129/s2: прямой штрек после обхода бастиона может вскрыть руду даже в золотой броне.
    // На прямой вторая ось нулевая. При угрозе пробуем обе боковые клетки с обычными проверками пола и лавы.
    const avoidGold = b => {
      if (!b || !BORE_GOLD.test(b.name) || !(require('../nether-cover') as typeof import('../nether-cover')).piglinsNearHonest(bot)) return false
      if (axes.length === 2 && (!ddx || !ddz)) {
        if (ddx) axes.push([0, 1], [0, -1])
        else axes.push([1, 0], [-1, 0])
      }
      return true
    }
    for (const [sx, sz] of axes) {
      if (stepped) break
      if (!sx && !sz) continue
      for (const dy of dys) {
        const feet = f.offset(sx, dy, sz)
        const head = feet.offset(0, 1, 0)
        // Вниз ступенькой тело проходит и клетку над новой головой, вверх —
        // клетку над своей головой (прыжок).
        const cells = dy < 0 ? [head.offset(0, 1, 0), head, feet] : dy > 0 ? [f.offset(0, 2, 0), head, feet] : [head, feet]
        const heat = cells.map(hot).find(Boolean)
        if (heat) { if (/lava/.test(heat)) lava++; why = `у забоя ${heat}`; continue }
        const floor = readSeen(feet.offset(0, -1, 0))
        if (floor && HEAT.test(floor.name)) { lava++; why = 'под полом забоя лава'; continue }
        const brick = cells.map(c => bot.blockAt(c)).find(b => b && BRICK.test(b.name))
        // Разведке кирпич — ответ; дороге домой — просто стена (прогон 12:
        // из коридора крепости штрек «находил» её на каждом шаге и не шёл).
        if (brick && !throughBricks) return out(true, { bricks: { name: brick.name, at: xyz(brick.position) } })
        if (cells.some(c => avoidGold(readSeen(c)))) { why = 'золото в забое (пиглины рядом)'; continue }
        const beforeExit = await bruteStep(feet)
        if (beforeExit) return out(false, { why: 'память брута: закрытый обход', bruteExit: beforeExit })
        let err = null
        for (const c of cells) {
          // Гравий сыплется сверху — до четырёх раз в ту же клетку.
          for (let k = 0; k < 4 && !err; k++) {
            if (ctl.aborted) return out(false, { why: 'прервано' })
            if (gameClock.now() >= deadline) return out(false, { why: 'время вышло' })
            const heat = hot(c)
            if (heat) { if (/lava/.test(heat)) lava++; err = `у забоя ${heat}`; break }
            err = await settle(c)
            if (err) break
            const b = bot.blockAt(c)
            if (!b || (b.boundingBox === 'empty' && !/fire/.test(b.name))) break
            // Спавнер не ломать: штрек к залу блейзов (fortress climbTo) и к комнате крепости шёл прямо на него.
            if (b.diggable === false || /bedrock|portal|^spawner$/.test(b.name)) { err = `${b.name} не копается`; break }
            // Кирпич с чешуйницей не ломать: выпущенная зовёт соседних (ферма,
            // штрек к комнате крепости A — «slain by Silverfish»).
            if (/^infested_/.test(b.name)) { err = `${b.name} — там чешуйница`; break }
            const cut = await clearCells(session, ctl, [c], avoidGold)
            dug += cut.dug
            if (cut.dug && BORE_GOLD.test(b.name)) bot._ndGoldBreakAt = gameClock.now()
            if (lavaNav.on(session) && await lavaNav.sealOpened(session, ctl, cells)) {
              lava++
              lavaNav.rewind(session)
              return out(false, { why: 'lava-nav: visible lava opened; forward step cancelled' })
            }
            if (await sealExposedLava(cells, f)) {
              return out(false, { why: 'лава вскрыта у забоя — заткнул, шаг отменён' })
            }
            const openedExit = await bruteStep(feet)
            if (openedExit) return out(false, { why: 'память брута: вскрыт опасный выход', bruteExit: openedExit })
            await sleep(60, ctl)
            err = await settle(c)
            if (err) break
            const remaining = bot.blockAt(c)
            if (!cut.stopped && remaining && /^(gravel|sand|red_sand)$/.test(remaining.name)) cut.stopped = `${b.name} остался на ${c.x},${c.y},${c.z} после копки`
            if (cut.stopped) {
              const refilled = cut.dug > 0 && cut.stopped === `${b.name} остался на ${c.x},${c.y},${c.z} после копки` &&
                remaining && /^(gravel|sand|red_sand)$/.test(remaining.name)
              if (!refilled || k === 3) err = cut.stopped
            }
          }
          if (err) break
        }
        if (err) { why = err; continue }
        if (ctl.aborted) return out(false, { why: 'прервано' })
        // Вскрыли лаву копкой — заткнуть и назад, в шаг не идти.
        if (await sealExposedLava(cells, f)) { why = 'лава вскрыта у забоя — заткнул'; continue }
        const after = cells.map(hot).find(h => h && /lava/.test(h))
        if (after) { lava++; why = `вскрыл ${after}`; continue }
        const fl = readSeen(feet.offset(0, -1, 0)) || bot.blockAt(feet.offset(0, -1, 0))
        let bridged = false
        if (fl && fl.boundingBox !== 'block') {
          if (HEAT.test(fl.name)) { lava++; why = 'под полом забоя лава'; continue }
          const drop = D.visibleDrop(bot, feet)
          if (drop.bottom && HEAT.test(drop.bottom.name)) { lava++; why = 'под забоем пустота над лавой'; continue }
          if (ghastVisible()) { why = 'гаст при мосте над обрывом'; continue }
          bot.setControlState('sneak', true)
          let r
          try {
            r = await placeBlockAt(bot, feet.offset(0, -1, 0), { steady: true, honest: true }).catch(e => ({ ok: false, reason: e.message }))
          } finally {
            if (!r || !r.ok) try { bot.setControlState('sneak', false) } catch {}
          }
          if (!r.ok) { why = `пол забоя не заложить: ${r.reason}`; continue }
          placed++
          bridged = true
        }
        const exit = await bruteStep(feet)
        if (exit) { if (bridged) try { bot.setControlState('sneak', false) } catch {}; return out(false, { why: 'память брута: шаг требует закрытого обхода', bruteExit: exit }) }
        const brutePrice = bruteMemory?.penalty(bot, feet) || 0
        const t0 = gameClock.now(), from = bot.entity.position.clone()
        const landed = () => {
          const p = bot.entity.position, v = bot.entity.velocity || { x: 0, z: 0 }
          return sameCell(p, feet) && bot.entity.onGround && Math.hypot(p.x - feet.x - .5, p.z - feet.z - .5) < .2 && Math.hypot(v.x, v.z) < .03
        }
        try {
          if (bridged) bot.setControlState('sneak', true)
          while (!ctl.aborted && gameClock.now() - t0 < 1800 && !landed()) {
            if (lavaNav.hazard(session)) { lavaNav.rewind(session); break }
            if (bot.entity?.isInLava || [feet, head, feet.offset(0, -1, 0)].some(p => { const b = bot.blockAt(p); return !!b && HEAT.test(b.name) })) break
            if (bruteMemory) {
              bruteMemory.observe(bot)
              if (bruteMemory.penalty(bot, feet) > brutePrice + 1) break
            }
            if (dy <= 0 && bot.entity.position.y < feet.y - .2) break
            const steer = (require('../blockmoves') as typeof import('../blockmoves')).steerTo(bot, bot.entity, { x: feet.x + .5, z: feet.z + .5 }, false)
            await bot.look(steer.yaw, 0, true)
            bot.setControlState('forward', steer.forward)
            bot.setControlState('jump', dy > 0 && bot.entity.position.y < feet.y)
            await sleep(50)
          }
        } finally { try { bot.setControlState('forward', false); bot.setControlState('jump', false); if (bridged) bot.setControlState('sneak', false) } catch {} }
        if (landed()) { moved++; stepped = true; break }
        if (bot.entity.position.distanceTo(from) > .25) return out(false, { why: 'клетка после шага изменилась — нужен новый обзор' })
        why = 'в забой не шагнуть'
      }
    }
    if (!stepped) return out(false, { why: why || 'штрек не пошёл' })
  }
  return out(false, { why: `за ${maxSteps} шагов штреком не дошёл` })
}

export { sleep, walkNear, inReach, clearCells, bore }

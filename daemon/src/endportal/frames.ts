'use strict'
// Крепость и портал в Край (endportal.ts): рамки: глаза в рамки, спавнер, вход в портал (mode=fill).
import * as gameClock from '../game-clock'
import { Vec3 } from 'vec3'
import { goals } from 'mineflayer-pathfinder'
import { sleep, xyz } from '../movement'
import { itemNamed, countOf, equipBestTool } from '../items'
import { eyePos } from '../perception'
import { seesBlock } from '../sight'
import * as worlds from '../worlds'
import * as pick from '../pick'
import { ROOM, clamp, placeOf, savePlace, walkTo, visibleOf } from './common'
import { clearSilverfish } from './silverfish'

const REACH = 4.5

// ------------------------------------------------------------------ fill

function frameState (bot, pos) {
  const b = bot.blockAt(pos)
  if (!b || b.name !== 'end_portal_frame') return null
  const pr = b.getProperties()
  return { pos, eye: String(pr.eye) === 'true', facing: pr.facing }
}

function frameAim (bot, pos) {
  for (const face of [new Vec3(0, 1, 0), new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1), new Vec3(0, -1, 0)]) {
    const point = pick.faceAim(bot, pos, face, { range: REACH })
    if (point) return { point, face }
  }
  return null
}

function nearbySilverfish (bot, radius = 8) {
  return (Object.values(bot.entities || {}) as any[]).some((e: any) =>
    e && e.name === 'silverfish' && e.isValid !== false && e.position && e.position.distanceTo(bot.entity.position) < radius)
}

function inOrNearLava (bot) {
  if (!bot.entity || !bot.entity.position) return false
  if (bot.entity.isInLava) return true
  const f = bot.entity.position.floored()
  return [f, f.offset(0, -1, 0)].some(q => { const b = bot.blockAt(q); return !!b && /lava/.test(b.name) })
}

async function stepOutOfLava (bot, ctl, anchor) {
  const f = bot.entity.position.floored()
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]
  let best = null
  for (const [dx, dz] of dirs) {
    for (const dy of [0, 1]) {
      const c = f.offset(dx, dy, dz)
      const fl = bot.blockAt(c.offset(0, -1, 0))
      const b0 = bot.blockAt(c)
      const b1 = bot.blockAt(c.offset(0, 1, 0))
      if (!fl || fl.boundingBox !== 'block' || /lava/.test(fl.name)) continue
      if (!b0 || b0.boundingBox !== 'empty' || /lava/.test(b0.name)) continue
      if (!b1 || b1.boundingBox !== 'empty' || /lava/.test(b1.name)) continue
      const d = anchor ? c.distanceTo(anchor) : 0
      if (!best || d > best.d) best = { c, d }
    }
  }
  if (!best) return
  const t0 = gameClock.now()
  try {
    while (!ctl.aborted && gameClock.now() - t0 < 1500 && inOrNearLava(bot)) {
      await bot.lookAt(best.c.offset(0.5, 1.5, 0.5), true).catch(() => {})
      bot.setControlState?.('forward', true)
      bot.setControlState?.('jump', true)
      await sleep(50)
    }
  } finally {
    bot.setControlState?.('forward', false)
    bot.setControlState?.('jump', false)
  }
}

// Спавнер чешуйниц на лестнице комнаты рождает их, пока тело в 16 бл.; укусы рвут вставку глаз аварийным отходом
// автопилота (ферма 02.10, neF-sh-3: оба захода fill прерваны — EMERGENCY, затем хп 7 и LOW_HP, этап «в Энд не вошёл»).
// Сломать его до вставки (кирка — 1–2 с; только видимый: копать сквозь стену нельзя), рождённых рядом — добить.
async function breakRoomSpawner (session, ctl, anchor, deadline) {
  const bot = session.bot
  const id = bot.registry.blocksByName.spawner.id
  const findVisibleSpawner = (r = 20) => visibleOf(bot, [id], r, 8).find(b => b.position.distanceTo(anchor) <= 8)?.position || null
  let sp = findVisibleSpawner(20)
  // Зашли сзади/сбоку — спавнер на лестнице может быть перекрыт рамкой: честно осмотреть сторону видимых ступеней.
  if (!sp && !ctl.aborted && gameClock.now() < deadline - 20000) {
    const stairsId = bot.registry.blocksByName.stone_brick_stairs?.id
    if (stairsId != null) {
      const stairs = visibleOf(bot, [stairsId], 16, 8).find(b => b.position.distanceTo(anchor) <= 8)?.position
      if (stairs && bot.entity.position.distanceTo(stairs) > 3) {
        await walkTo(bot, ctl, stairs, 2, Math.max(1000, Math.min(12000, deadline - gameClock.now() - 20000)))
        sp = findVisibleSpawner(16)
      }
    }
  }
  const hasFish = nearbySilverfish(bot, 8)
  if (!sp) {
    if (hasFish && !ctl.aborted) {
      try { await clearSilverfish(session, ctl, { radius: 8, timeoutSeconds: 15, retreatAtHealth: 10 }) } catch {}
      sp = findVisibleSpawner(16)
      if (!sp) return { at: null, broken: false, fought: true }
    } else return null
  }
  const out: any = { at: xyz(sp), broken: false }
  const c = sp.offset(0.5, 0.5, 0.5)
  if (eyePos(bot).distanceTo(c) > 4.2) await walkTo(bot, ctl, sp, 3, Math.max(1000, Math.min(20000, deadline - gameClock.now() - 60000)))
  const b = bot.blockAt(sp)
  if (!b || b.name !== 'spawner') { out.broken = true; return out }
  try {
    await equipBestTool(bot, b)
    const point = pick.blockAim(bot, sp, { range: 4.5, seeThrough: null })
    if (!point || ctl.aborted || gameClock.now() > deadline) { out.why = 'не дотянулся, не видно или прервано' } else {
      await bot.lookAt(point, true)
      let check = pick.blockAim(bot, sp, { range: 4.5, seeThrough: null })
      if (!check || ctl.aborted || gameClock.now() > deadline) {
        out.why = 'прицел или обстановка изменились'
      } else {
        if (check.distanceTo(point) > 0.35) {
          await bot.lookAt(check, true)
          check = pick.blockAim(bot, sp, { range: 4.5, seeThrough: null })
        }
        if (!check || ctl.aborted || gameClock.now() > deadline) {
          out.why = 'прицел или обстановка изменились'
        } else {
          await bot.dig(b, 'ignore'); out.broken = true
        }
      }
    }
  } catch (e) { out.why = e.message.slice(0, 80) }
  // Добить чешуйниц рядом 1-ударным топором, даже если спавнер не удалось сломать с первого раза.
  if (nearbySilverfish(bot, 8) && !ctl.aborted) {
    try { await clearSilverfish(session, ctl, { radius: 8, timeoutSeconds: 18, retreatAtHealth: 10 }) } catch {}
    out.fought = true
  }
  return out
}

async function roomSafetyCheck (session, ctl, anchor, deadline, spawnerState) {
  const bot = session.bot
  if (ctl.aborted || gameClock.now() > deadline) return
  if (inOrNearLava(bot)) await stepOutOfLava(bot, ctl, anchor)
  if ((bot.health ?? 20) < 14 && !ctl.aborted) {
    try { await (require('../actions') as typeof import('../actions')).eat(session, {}) } catch {}
  }
  const hasFish = nearbySilverfish(bot, 5.5)
  const otherFoe = typeof bot.nearestEntity === 'function' ? (require('../combat') as typeof import('../combat')).nearestHostile(bot, 6) : null
  if ((hasFish || otherFoe) && !ctl.aborted) {
    if (hasFish) {
      try { await clearSilverfish(session, ctl, { radius: 6.5, timeoutSeconds: 15, retreatAtHealth: 10 }) } catch {}
    }
    if (otherFoe && otherFoe.name !== 'silverfish' && !ctl.aborted) {
      try { await (require('../combat') as typeof import('../combat')).fight(session, ctl, { target: '#' + otherFoe.id, timeoutSeconds: 15, retreatAtHealth: 10 }) } catch {}
    }
    if (!spawnerState?.broken && !ctl.aborted) {
      const sp = await breakRoomSpawner(session, ctl, anchor, deadline).catch(() => null)
      if (sp?.broken && spawnerState) spawnerState.broken = true
    }
  }
}

function scanPortalBlocks (bot, id, name, anchor, radius = 12) {
  const seen = new Map<string, any>()
  const add = (p: any) => {
    if (!p) return
    const f = p.floored ? p.floored() : new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))
    const k = `${f.x},${f.y},${f.z}`
    if (seen.has(k)) return
    const b = bot.blockAt(f)
    if (b && b.name === name && seesBlock(bot, b)) seen.set(k, f)
  }
  // Mineflayer findBlocks(maxDistance=8) использует OctahedronIterator радиусом 1 (L1<=1) и пропускает
  // диагональные чанки, когда портальная комната сидит на углу чанков (w17b-l2-sh-dragon s4: 11/12 и 10/12).
  // Объединяем findBlocks(maxDistance>=12) с прямым обходом куба ±6×±2×±6 вокруг anchor.
  if (typeof bot.findBlocks === 'function') {
    for (const p of bot.findBlocks({ matching: [id], maxDistance: Math.max(radius, 12), point: anchor, count: 24 })) add(p)
  }
  if (typeof bot.blockAt === 'function') {
    const base = anchor.floored ? anchor.floored() : new Vec3(Math.floor(anchor.x), Math.floor(anchor.y), Math.floor(anchor.z))
    for (let dx = -6; dx <= 6; dx++) {
      for (let dy = -2; dy <= 2; dy++) {
        for (let dz = -6; dz <= 6; dz++) {
          const q = base.offset(dx, dy, dz)
          const b = bot.blockAt(q)
          if (b && (b.name === name || (id != null && b.type === id))) add(q)
        }
      }
    }
  }
  return [...seen.values()]
}

function estimateRingCenter (frames) {
  let sx = 0; let sz = 0; let sy = 0
  const cxVotes: number[] = []
  const czVotes: number[] = []
  for (const f of frames) {
    sx += f.pos.x; sy += f.pos.y; sz += f.pos.z
    if (f.facing === 'east') cxVotes.push(f.pos.x + 2)
    else if (f.facing === 'west') cxVotes.push(f.pos.x - 2)
    else if (f.facing === 'south') czVotes.push(f.pos.z + 2)
    else if (f.facing === 'north') czVotes.push(f.pos.z - 2)
  }
  const n = Math.max(1, frames.length)
  const cx = cxVotes.length ? Math.round(cxVotes.reduce((a, b) => a + b, 0) / cxVotes.length) : Math.round(sx / n)
  const cy = Math.round(sy / n)
  const cz = czVotes.length ? Math.round(czVotes.reduce((a, b) => a + b, 0) / czVotes.length) : Math.round(sz / n)
  return new Vec3(cx, cy, cz)
}

function pickRingApproachSpot (bot, center, frames, triedKeys: Set<string>) {
  // Предпочитаем безопасную клетку снаружи кольца (|dx|=3 или |dz|=3) ближе к недостающей дуге рамок, обходя лаву.
  const avgX = frames.reduce((s, f) => s + f.pos.x, 0) / Math.max(1, frames.length)
  const avgZ = frames.reduce((s, f) => s + f.pos.z, 0) / Math.max(1, frames.length)
  // Недостающие рамки — на противоположной от центра масс видимых рамок стороне кольца.
  const missX = center.x + (center.x - avgX) * 2
  const missZ = center.z + (center.z - avgZ) * 2
  const me = bot.entity.position
  const cands: { pos: any, score: number, key: string }[] = []
  for (let ox = -3; ox <= 3; ox++) {
    for (let oz = -3; oz <= 3; oz++) {
      if (Math.max(Math.abs(ox), Math.abs(oz)) !== 3) continue
      for (const dy of [0, 1, -1]) {
        const c = new Vec3(center.x + ox, center.y + dy, center.z + oz)
        const key = `${c.x},${c.y},${c.z}`
        if (triedKeys.has(key)) continue
        const fl = bot.blockAt(c.offset(0, -1, 0))
        const b0 = bot.blockAt(c)
        const b1 = bot.blockAt(c.offset(0, 1, 0))
        if (!fl || fl.boundingBox !== 'block' || /lava|fire/.test(fl.name || '')) continue
        if (!b0 || b0.boundingBox !== 'empty' || /lava|fire/.test(b0.name || '')) continue
        if (!b1 || b1.boundingBox !== 'empty' || /lava|fire/.test(b1.name || '')) continue
        const nearLava = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) => {
          const nb = bot.blockAt(c.offset(dx, -1, dz))
          return !!nb && /lava/.test(nb.name || '')
        })
        const isStair = /stairs/.test(fl.name || '')
        const dMiss = Math.hypot(c.x - missX, c.z - missZ)
        const dMe = Math.hypot(c.x + 0.5 - me.x, c.z + 0.5 - me.z)
        const score = dMiss * 1.5 + dMe * 0.4 + (nearLava ? 4 : 0) + (isStair ? 1.5 : 0)
        cands.push({ pos: c, score, key })
      }
    }
  }
  cands.sort((a, b) => a.score - b.score)
  return cands[0] || null
}

async function fillFrames (session, ctl, p: any = {}) {
  const bot = session.bot
  const mcData = session.mcData
  const t0 = gameClock.now()
  const deadline = t0 + clamp(p.timeoutSeconds ?? 180, 20, 600) * 1000 - 3000
  const frameId = mcData.blocksByName.end_portal_frame.id
  const portalId = mcData.blocksByName.end_portal.id
  // Рамки комнаты: сначала видимые, от них — вся дюжина вокруг.
  const seen = visibleOf(bot, [frameId], 24, 24)
  const rec = placeOf(session, ROOM)
  let anchor = seen.length ? seen[0].position : (rec && worlds.worldOfRecord(rec) === worlds.worldOf(bot) ? new Vec3(rec.x, rec.y, rec.z) : null)
  if (!anchor) return { lit: false, stopped: 'рамок портала не вижу и в памяти их нет — сначала mc_stronghold mode=room' }
  // Запись из памяти далеко — это другая комната (или другая крепость): туда
  // вставка глаз не ходит, это работа room/go (прогон 2026-09-25: fill по
  // записи прошлой крепости 30 с шагал к ней за 5000 блоков).
  if (!seen.length && bot.entity.position.distanceTo(anchor) > 48) {
    return { lit: false, stopped: `рамок не вижу, а комната в памяти в ${Math.round(bot.entity.position.distanceTo(anchor))} блоках на ${anchor.x},${anchor.y},${anchor.z} — сначала дойди до неё (mc_stronghold mode=room)` }
  }
  if (bot.entity.position.distanceTo(anchor) > 10) {
    await walkTo(bot, ctl, anchor, 3, Math.min(30000, deadline - gameClock.now()))
  }
  let frames = scanPortalBlocks(bot, frameId, 'end_portal_frame', anchor, 12)
    .map(pos => frameState(bot, pos)).filter(Boolean)
  let already = scanPortalBlocks(bot, portalId, 'end_portal', anchor, 12)
  // Видно 3..11 рамок (например, 11/12 с порога комнаты — w17b-l2-sh-dragon s4): сам шагни к центру/недостающей дуге
  // кольца (обходя лаву и ступени), досмотри 12-ю рамку и вставь очи вместо отказа «подойди ближе».
  if (!already.length && frames.length >= 3 && frames.length < 12) {
    const triedSpots = new Set<string>()
    for (let step = 0; step < 2 && frames.length < 12 && !already.length && !ctl.aborted && gameClock.now() < deadline - 15000; step++) {
      const center = estimateRingCenter(frames)
      anchor = center
      const spot = pickRingApproachSpot(bot, center, frames, triedSpots)
      if (spot) {
        triedSpots.add(spot.key)
        await walkTo(bot, ctl, spot.pos, 1, Math.min(15000, deadline - gameClock.now()))
      } else {
        await walkTo(bot, ctl, center, 3, Math.min(15000, deadline - gameClock.now()))
      }
      if (inOrNearLava(bot)) await stepOutOfLava(bot, ctl, center)
      try { await bot.lookAt(center.offset(0.5, 0.5, 0.5), true) } catch {}
      await sleep(150)
      frames = scanPortalBlocks(bot, frameId, 'end_portal_frame', center, 12)
        .map(pos => frameState(bot, pos)).filter(Boolean)
      already = scanPortalBlocks(bot, portalId, 'end_portal', center, 12)
    }
  }
  if (already.length) {
    const c = already.reduce((a, v) => a.plus(v), new Vec3(0, 0, 0)).scaled(1 / already.length)
    const portal = { x: Math.floor(c.x), y: already[0].y, z: Math.floor(c.z) }
    if (p.enter) {
      const en: any = await enterPortal(session, ctl, portal, deadline)
      return { lit: true, already: true, portal, entered: en.entered, enter: en, stopped: en.entered ? undefined : `в портал не вошёл: ${en.why}` }
    }
    return {
      lit: true,
      already: true,
      portalBlocks: already.length,
      frames: frames.length,
      withEye: frames.filter(f => f.eye).length,
      placed: 0,
      portal: { x: Math.floor(c.x), y: already[0].y, z: Math.floor(c.z) },
      note: 'портал в Край уже горит — 9 клеток end_portal'
    }
  }
  const empty = frames.filter(f => !f.eye)
  const have = countOf(bot, 'ender_eye')
  if (frames.length < 12) {
    return { lit: false, frames: frames.length, stopped: `вижу только ${frames.length} рамок из 12 — подойди ближе к комнате (mc_stronghold mode=room) и позови снова` }
  }
  if (have < empty.length) {
    return {
      lit: false,
      frames: frames.length,
      withEye: frames.length - empty.length,
      need: { what: 'ender_eye', count: empty.length - have, have },
      stopped: `пустых рамок ${empty.length}, а глаз ${have} — не хватает ${empty.length - have}. ` +
        'Око: mc_craft item=ender_eye (blaze_powder + ender_pearl, бесформенный рецепт).'
    }
  }

  const spawnerRoom: any = await breakRoomSpawner(session, ctl, anchor, deadline).catch(e => ({ why: e.message }))
  const spawnerState = { broken: !!(spawnerRoom && spawnerRoom.broken) }
  const placed = []
  let failedAt = []
  const me0 = bot.entity.position
  // Ближние сначала, дальше — по кругу от текущего места.
  const order = empty.slice().sort((a, b) => a.pos.distanceTo(me0) - b.pos.distanceTo(me0))
  const tryPlaceFrame = async (f, failedList) => {
    await roomSafetyCheck(session, ctl, anchor, deadline, spawnerState)
    if (ctl.aborted || gameClock.now() > deadline) return
    const curState = frameState(bot, f.pos)
    if (!curState || curState.eye) return
    let aim = frameAim(bot, f.pos)
    if (!aim) {
      await walkTo(bot, ctl, f.pos, 2, Math.min(20000, deadline - gameClock.now()))
      aim = frameAim(bot, f.pos)
    }
    if (!aim && !f.retried) {
      f.retried = true
      // Не на саму рамку: внутри кольца — бассейн лавы под порталом (ферма,
      // крепость A: «tried to swim in lava» при заливке) — только туда, откуда
      // рамку видно с 4 блоков.
      for (const g of [new goals.GoalLookAtBlock(f.pos, bot.world, { reach: 4 })]) {
        if (aim || ctl.aborted) break
        try { await Promise.race([bot.pathfinder.goto(g), sleep(Math.min(15000, Math.max(1000, deadline - gameClock.now())))]) } catch {}
        try { bot.pathfinder.setGoal(null) } catch {}
        aim = frameAim(bot, f.pos)
      }
    }
    if (!aim) {
      failedList.push({ f, at: xyz(f.pos), why: 'нет доступной прицелом грани рамки' })
      return
    }
    const eyeItem = itemNamed(bot, 'ender_eye')
    if (!eyeItem) { failedList.push({ f, at: xyz(f.pos), why: 'глаза кончились', noEyes: true }); return }
    try {
      await bot.equip(eyeItem, 'hand')
      if (ctl.aborted || gameClock.now() > deadline) return
      const block = bot.blockAt(f.pos)
      if (!block || block.name !== 'end_portal_frame' || String(block.getProperties().eye) === 'true') return
      aim = frameAim(bot, f.pos)
      if (!aim) { failedList.push({ f, at: xyz(f.pos), why: 'прицел изменился при смене предмета' }); return }
      await bot.lookAt(aim.point, true)
      let check = frameAim(bot, f.pos)
      if (ctl.aborted || gameClock.now() > deadline) return
      if (!check) {
        failedList.push({ f, at: xyz(f.pos), why: 'прицел изменился перед вставкой' }); return
      }
      // Допуск на микро-сдвиг (толчок чешуйницы): та же видимая грань в пределах 0.35 бл. годна; иначе один до-поворот.
      if (!check.face.equals(aim.face) || check.point.distanceTo(aim.point) > 0.35) {
        await bot.lookAt(check.point, true)
        const check2 = frameAim(bot, f.pos)
        if (ctl.aborted || gameClock.now() > deadline) return
        if (!check2 || !check2.face.equals(check.face)) {
          failedList.push({ f, at: xyz(f.pos), why: 'прицел изменился перед вставкой' }); return
        }
        check = check2
      }
      aim = check
      // activateBlock заново смотрит в центр блока; _genericPlace сохраняет проверенную грань рамки высотой 0.8125.
      await bot._genericPlace(block, aim.face, { forceLook: 'ignore', delta: aim.point.minus(f.pos), swingArm: 'right' })
    } catch (e) {
      failedList.push({ f, at: xyz(f.pos), why: e.message.slice(0, 60) })
      return
    }
    let ok = false
    for (let i = 0; i < 15 && !ok; i++) {
      await sleep(100)
      const s = frameState(bot, f.pos)
      ok = !!(s && s.eye)
    }
    if (ok) placed.push(xyz(f.pos))
    else failedList.push({ f, at: xyz(f.pos), why: 'око не встало (сервер не подтвердил)' })
  }
  for (const f of order) {
    if (ctl.aborted || gameClock.now() > deadline) break
    await tryPlaceFrame(f, failedAt)
    if (failedAt.some(x => x.noEyes)) break
  }
  // Один повтор для рамок, которые сорвались из-за сдвига/чешуйницы, если глаза ещё есть.
  if (failedAt.length && !failedAt.some(x => x.noEyes) && !ctl.aborted && gameClock.now() < deadline && countOf(bot, 'ender_eye') > 0) {
    const retryFrames = failedAt.map(x => x.f).filter(f => { const s = frameState(bot, f.pos); return s && !s.eye })
    const secondFail = []
    for (const f of retryFrames) {
      if (ctl.aborted || gameClock.now() > deadline) break
      await tryPlaceFrame(f, secondFail)
      if (secondFail.some(x => x.noEyes)) break
    }
    failedAt = secondFail
  }
  const failedReport = failedAt.map(({ at, why }) => ({ at, why }))

  await sleep(400)
  const portal = scanPortalBlocks(bot, portalId, 'end_portal', anchor, 12)
  const after = scanPortalBlocks(bot, frameId, 'end_portal_frame', anchor, 12)
    .map(pos => frameState(bot, pos)).filter(Boolean)
  const withEye = after.filter(f => f.eye).length
  const lit = portal.length > 0
  const detail: any = {
    lit,
    portalBlocks: portal.length,
    frames: after.length,
    withEye,
    placed: placed.length,
    failed: failedReport.length ? failedReport : undefined,
    eyesLeft: countOf(bot, 'ender_eye'),
    spawner: spawnerRoom || undefined,
    at: xyz(bot.entity.position),
    seconds: Math.round((gameClock.now() - t0) / 1000)
  }
  if (lit) {
    const c = portal.reduce((a, v) => a.plus(v), new Vec3(0, 0, 0)).scaled(1 / portal.length)
    detail.portal = { x: Math.floor(c.x), y: portal[0].y, z: Math.floor(c.z) }
    savePlace(session, ROOM, { ...detail.portal, dimension: 'overworld', lit: true, note: `портал в Край горит, видно клеток end_portal: ${portal.length}` },
      `портал в Край горит: ${detail.portal.x},${detail.portal.y},${detail.portal.z}`)
    detail.note = `Портал в Край горит: ${portal.length} клеток end_portal над лавой. Вставил ${placed.length} глаз(а). ` +
      'Шаг в портал переносит в Край сразу, без задержки, и назад оттуда только через дракона — не наступай случайно.'
    if (p.enter) {
      const en: any = await enterPortal(session, ctl, detail.portal, deadline + 3000)
      detail.entered = en.entered
      detail.enter = en
      if (!en.entered) detail.stopped = `портал горит, но войти не вышло: ${en.why}`
    }
  } else {
    detail.stopped = `портал не загорелся: с оком ${withEye} рамок из ${after.length}` +
      (failedReport.length ? `; не вышло: ${failedReport.slice(0, 3).map(f => f.why).join('; ')}` : '')
  }
  return detail
}

// Войти в горящий портал (fill enter:true): встать на рамку — её верх на
// +0.8125, портал вровень с рамками и без коллизии — и шагнуть к центру 3x3.
// Перенос мгновенный; свидетель — мир бота сменился на Край.
async function enterPortal (session, ctl, portal, deadline) {
  const bot = session.bot
  const from = worlds.worldOf(bot)
  const out: any = { tries: 0 }
  const frameId = session.mcData.blocksByName.end_portal_frame.id
  const centre = new Vec3(portal.x + 0.5, portal.y, portal.z + 0.5)
  const frames = scanPortalBlocks(bot, frameId, 'end_portal_frame', centre, 12)
    .sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position))
  if (!frames.length) return { entered: false, why: 'рамок у портала не вижу' }
  const switched = new Promise<any>(resolve => {
    const f = () => { if (worlds.worldOf(bot) !== from) { bot.removeListener('respawn', f); resolve(true) } }
    bot.on('respawn', f)
    gameClock.setTimeout(() => { bot.removeListener('respawn', f); resolve(false) }, Math.max(3000, deadline - gameClock.now()))
  })
  for (const f of frames.slice(0, 4)) {
    if (ctl.aborted || gameClock.now() > deadline || worlds.worldOf(bot) !== from) break
    out.tries++
    if (inOrNearLava(bot)) await stepOutOfLava(bot, ctl, centre)
    if (nearbySilverfish(bot, 4) && (bot.health ?? 20) < 14 && !ctl.aborted) {
      try { await (require('../combat') as typeof import('../combat')).fight(session, ctl, { timeoutSeconds: 10, retreatAtHealth: 6 }) } catch {}
    }
    const w = await walkTo(bot, ctl, f.offset(0.5, 1, 0.5), 0.6, Math.min(20000, deadline - gameClock.now()))
    if (!w.ok && bot.entity.position.distanceTo(f.offset(0.5, 1, 0.5)) > 2) { out.why = `к рамке не подошёл: ${w.error}`; continue }
    const t0 = gameClock.now()
    try {
      while (!ctl.aborted && gameClock.now() - t0 < 4000 && worlds.worldOf(bot) === from) {
        if (inOrNearLava(bot)) { await stepOutOfLava(bot, ctl, centre); break }
        await bot.lookAt(centre.offset(0, 0.5, 0), true).catch(() => {})
        bot.setControlState('forward', true)
        bot.setControlState('jump', bot.entity.onGround && bot.entity.position.y < f.y + 0.7)
        await sleep(50)
      }
    } finally {
      bot.setControlState('forward', false)
      bot.setControlState('jump', false)
    }
    if (worlds.worldOf(bot) !== from) break
  }
  const ok = worlds.worldOf(bot) !== from || await Promise.race([switched, sleep(3000).then(() => false)])
  out.entered = ok && worlds.worldOf(bot) === 'the_end'
  out.world = worlds.worldOf(bot)
  if (!out.entered && !out.why) out.why = 'шагнул к центру, а мир не сменился'
  if (out.entered) {
    savePlace(session, ROOM, { ...portal, dimension: 'overworld', lit: true, entered: true, note: 'портал в Край горит; через него уже входил' }, 'вошёл в портал — я в Краю')
  }
  return out
}

export {
  REACH, frameState, frameAim, scanPortalBlocks, estimateRingCenter, breakRoomSpawner, fillFrames, enterPortal
}

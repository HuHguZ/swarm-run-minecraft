'use strict'
// Крепость и портал в Край (endportal.ts): общее — место в памяти, кирпич крепости, честный спуск, ходьба, чешуйницы, видимые рамки.
import * as gameClock from '../game-clock'
import { Vec3 } from 'vec3'
import { goals } from 'mineflayer-pathfinder'
import { stuckGuard } from '../movement'
import { seesBlock } from '../sight'

const PLACE = 'крепость'
const ROOM = 'портал в Край'

// Кирпич крепости. Каменный кирпич в верхнем мире сам по себе не растёт —
// увидел его под землёй, значит, ты в крепости (или в руинах/иглу, что
// отличит только комната).
const BRICKS = /^(stone_bricks|mossy_stone_bricks|cracked_stone_bricks|chiseled_stone_bricks|infested_(stone_bricks|mossy_stone_bricks|cracked_stone_bricks|chiseled_stone_bricks)|stone_brick_stairs|mossy_stone_brick_stairs|stone_brick_slab|iron_bars|end_portal_frame)$/

function clamp (v, lo, hi) { return Math.max(lo, Math.min(hi, v)) }

// Честный спуск (S5e 07.10, AGENTS.md «как на случайном сиде»): решения шахты, штрека и выбора колонки — только по видимому
// (луч глаз) и слышимому; толща не читается. scan («полный скан») и ND_HONEST_SHAFT=0 — прежний ход по прогруженным чанкам.
function honestDescent () { return process.env.ND_HONEST_SHAFT !== '0' && (require('../perception/knowledge') as typeof import('../perception/knowledge')).level() !== 'scan' }

// Клетка, как её знает игрок: в честном режиме — только видимая сейчас (иначе null — «не знаю»).
function look (bot, p) {
  if (!honestDescent()) return bot.blockAt(p)
  try { return (require('../perception/eyes') as typeof import('../perception/eyes')).seesNow(bot, p) ? bot.blockAt(p) : null } catch { return null }
}
const log = (what, o) => console.log('[stronghold]', what, JSON.stringify(o))

function placeOf (session, name) {
  const places = (session.journal.state && session.journal.state.places) || {}
  return places[name] || null
}

function savePlace (session, name, rec, journalText) {
  session.journal.patch(s => {
    if (!s.places) s.places = {}
    s.places[name] = { ...(s.places[name] || {}), ...rec }
  })
  if (journalText) session.journal.append(name, journalText, new Vec3(rec.x, rec.y ?? 0, rec.z))
}

function visibleLavaAt (bot, pos) {
  const b = bot.blockAt(pos)
  if (!b || b.name !== 'lava') return false
  const me = bot.entity?.position
  if (me && Math.hypot(pos.x + 0.5 - me.x, pos.z + 0.5 - me.z) <= 1.8 && Math.abs(pos.y - me.y) <= 2.2) return true
  try { return seesBlock(bot, b) } catch { return false }
}

// Цена шага рядом с видимой лавой в коридоре крепости (w18-l2-sh-dragon s4: смерть в лаве на y=41).
// Прямо в лаву — Infinity; вплотную сбоку — +150 (обходит лаву в коридорах/пещерах, но не запирает мосток портальной комнаты).
function lavaStepCost (bot, pos) {
  if (!pos) return 0
  if (visibleLavaAt(bot, pos) || visibleLavaAt(bot, pos.offset(0, -1, 0))) return Infinity
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    if (visibleLavaAt(bot, pos.offset(dx, 0, dz)) || visibleLavaAt(bot, pos.offset(dx, -1, dz))) return 150
  }
  return 0
}

async function walkTo (bot, ctl, target, range, ms) {
  const goal = new goals.GoalNear(target.x, target.y, target.z, range)
  const guard = stuckGuard(bot, ctl, 10000)
  let timer = null
  let lavaTimer = null
  try {
    await Promise.race([
      bot.pathfinder.goto(goal),
      guard.promise,
      new Promise<any>((_resolve, reject) => { timer = gameClock.setTimeout(() => reject(new Error('время вышло')), Math.max(500, ms)) }),
      new Promise<any>((_resolve, reject) => {
        lavaTimer = gameClock.setInterval(() => {
          const e = bot.entity
          if (!e || !e.position) return
          if (e.isInLava) { reject(new Error('лава под ногами')); return }
          const fx = -Math.sin(e.yaw || 0); const fz = -Math.cos(e.yaw || 0)
          const ahead = new Vec3(Math.floor(e.position.x + fx * 0.9), Math.floor(e.position.y), Math.floor(e.position.z + fz * 0.9))
          const floorAhead = bot.blockAt(ahead.offset(0, -1, 0))
          const solidFloor = !!floorAhead && floorAhead.boundingBox === 'block'
          if (visibleLavaAt(bot, ahead) || (!solidFloor && visibleLavaAt(bot, ahead.offset(0, -1, 0)))) {
            reject(new Error('лава на пути'))
          }
        }, 100)
      }),
      // Обрыв (nether.guarded: ударили по дороге) — не ждать конца пути.
      new Promise<any>((_resolve, reject) => { if (ctl && Array.isArray(ctl.onAbort)) ctl.onAbort.push(() => reject(new Error('прервано'))) })
    ])
    if (ctl?.aborted || !goal.isEnd(bot.entity.position.floored())) throw new Error('не дошёл до цели в крепости')
    return { ok: true }
  } catch (e) {
    try { bot.pathfinder.setGoal(null) } catch {}
    return { ok: false, error: e.message }
  } finally {
    guard.stop()
    if (timer) gameClock.clearTimeout(timer)
    if (lavaTimer) gameClock.clearInterval(lavaTimer)
  }
}

// Кирпич с чешуйницей (infested_*) выглядит как обычный, но сломать его —
// выпустить чешуйницу, а она зовёт соседних (лаборатория 2026-09-27, прогон
// 16: «slain by Silverfish»; первый кирпич шахты у -1024,5680 — infested).
// На время работы в крепости pathfinder их не ломает (blocksCantBreak).
const INFESTED = /^infested_/
function noInfested (bot) {
  const mv = bot.pathfinder && bot.pathfinder.movements
  const added = []
  let lavaFn = null
  if (mv && mv.blocksCantBreak) {
    for (const b of ((Object.values(bot.registry.blocksByName) as any[]) as any)) {
      if (INFESTED.test(b.name) && !mv.blocksCantBreak.has(b.id)) { mv.blocksCantBreak.add(b.id); added.push(b.id) }
    }
  }
  if (mv && Array.isArray(mv.exclusionAreasStep)) {
    lavaFn = b => (b && b.position) ? lavaStepCost(bot, b.position) : 0
    mv.exclusionAreasStep.push(lavaFn)
  }
  return () => {
    for (const id of added) { try { mv.blocksCantBreak.delete(id) } catch {} }
    if (lavaFn && mv && Array.isArray(mv.exclusionAreasStep)) {
      const idx = mv.exclusionAreasStep.indexOf(lavaFn)
      if (idx >= 0) mv.exclusionAreasStep.splice(idx, 1)
    }
  }
}

// Рамки, которые ВИДНО (луч от глаз): рамку за стеной честно не замечаем.
function visibleOf (bot, ids, radius, count = 64) {
  const out = []
  const found = bot.findBlocks({ matching: ids, maxDistance: radius, count })
  for (const p of found) {
    const b = bot.blockAt(p)
    if (b && seesBlock(bot, b)) out.push(b)
  }
  return out
}

export {
  PLACE, ROOM, BRICKS, clamp, honestDescent, look, log, placeOf, savePlace, visibleLavaAt, lavaStepCost, walkTo, INFESTED, noInfested, visibleOf
}

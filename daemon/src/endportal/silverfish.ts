'use strict'
// Защита от чешуйниц в крепости (Minecraft 1.21.11, честный RSG):
// У чешуйницы 8 хп. Удар каменным мечом (5 урона < 8) оставляет её живой и включает
// SilverfishWakeUpFriendsGoal (21×11×21 заражённых кирпичей вокруг взрываются в рой — w27 s1/s3).
// Полностью заряженный удар топором (stone/copper/iron/diamond/netherite_axe: 9–10 урона)
// или незеритовым мечом (8 урона) убивает чешуйницу с 1 удара — друзья НЕ просыпаются.
import * as gameClock from '../game-clock'
import { sleep } from '../movement'
import { bestWeapon } from '../items'
import { raySees, eyePos } from '../perception'
import { visibleLavaAt } from './common'

export interface SilverfishWeapon {
  item: any
  name: string
  damage: number
  cooldownMs: number
  oneShot: boolean
}

// Оружие 1.21.11 с уроном >= 8.0 за один полностью заряженный удар (убивает чешуйницу 8 HP с 1 удара).
// Порядок: сначала быстрее перезарядка, затем выше урон.
const ONE_SHOT_TABLE: { name: string, damage: number, cooldownMs: number }[] = [
  { name: 'netherite_sword', damage: 8, cooldownMs: 680 },
  { name: 'netherite_axe', damage: 10, cooldownMs: 1050 },
  { name: 'diamond_axe', damage: 9, cooldownMs: 1050 },
  { name: 'iron_axe', damage: 9, cooldownMs: 1180 },
  { name: 'stone_axe', damage: 9, cooldownMs: 1320 },
  { name: 'copper_axe', damage: 9, cooldownMs: 1320 }
]

export function bestSilverfishWeapon (bot): SilverfishWeapon | null {
  const items = bot?.inventory?.items ? bot.inventory.items() : []
  for (const spec of ONE_SHOT_TABLE) {
    const it = items.find((i: any) => i && i.name === spec.name)
    if (it) return { item: it, name: spec.name, damage: spec.damage, cooldownMs: spec.cooldownMs, oneShot: true }
  }
  const fb = typeof bestWeapon === 'function' ? bestWeapon(bot) : null
  if (!fb) return null
  const isAxe = /_axe$/.test(fb.name)
  return { item: fb, name: fb.name, damage: isAxe ? 7 : 5, cooldownMs: isAxe ? 1250 : 680, oneShot: false }
}

export function nearbySilverfishList (bot, radius = 6.5): any[] {
  const me = bot?.entity?.position
  if (!me || !bot?.entities) return []
  return (Object.values(bot.entities) as any[])
    .filter((e: any) =>
      e && e.name === 'silverfish' && e.isValid !== false && e.position &&
      Math.abs(e.position.y - me.y) <= 3.5 &&
      e.position.distanceTo(me) <= radius)
    .sort((a: any, b: any) => a.position.distanceTo(me) - b.position.distanceTo(me))
}

export function hasSilverfishNear (bot, radius = 5.5): boolean {
  return nearbySilverfishList(bot, radius).length > 0
}

function canSeeSilverfish (bot, sf): boolean {
  if (!sf?.position || !bot?.entity?.position) return false
  if (typeof bot.blockAt !== 'function') return true
  const from = eyePos(bot)
  const target = sf.position.offset(0, 0.2, 0)
  const delta = target.minus(from)
  const dist = delta.norm()
  if (dist < 0.2) return true
  const sfCell = target.floored()
  const steps = Math.max(2, Math.ceil(dist / 0.25))
  for (let i = 1; i < steps; i++) {
    const t = i / steps
    const p = from.offset(delta.x * t, delta.y * t, delta.z * t).floored()
    if (p.x === sfCell.x && p.y === sfCell.y && p.z === sfCell.z) continue
    const b = bot.blockAt(p)
    if (b && b.boundingBox === 'block') return false
  }
  try {
    return bot.world?.raycast ? raySees(bot, from, target) : true
  } catch {
    return true
  }
}

function canPillarSafe (bot): boolean {
  if (typeof bot?.blockAt !== 'function' || !bot?.entity?.position) return false
  const f = bot.entity.position.floored()
  const b2 = bot.blockAt(f.offset(0, 2, 0))
  const b3 = bot.blockAt(f.offset(0, 3, 0))
  return !!b2 && b2.boundingBox === 'empty' && !!b3 && b3.boundingBox === 'empty'
}

function hasFoodItem (bot): boolean {
  const items = bot?.inventory?.items ? bot.inventory.items() : []
  return items.some((i: any) => i && /^(cooked_|baked_potato|bread|golden_apple|enchanted_golden_apple|apple|carrot|golden_carrot|melon_slice|sweet_berries|pumpkin_pie|mushroom_stew|rabbit_stew|beetroot_soup|dried_kelp|beef|porkchop|mutton|chicken|rabbit|cod|salmon)$/.test(i.name))
}

export interface ClearSilverfishResult {
  killed: number
  swings: number
  retreated: boolean
  oneShotWeapon: string | null
  hp: number
}

// Зачистка чешуйниц по-честному: берём топор (>=9 урона), ждём полный заряд, бьём точно в хитбокс (y+0.15)
// по прямой видимости (не сквозь стены). При падении хп <= retreatAtHealth — едим (при рое >=2 — на 2 блока вверх),
// чтобы никогда не свалиться в hp 5..8 под роем.
export async function clearSilverfish (session, ctl, opts: any = {}): Promise<ClearSilverfishResult> {
  const bot = session.bot
  const radius = opts.radius ?? 6.5
  const timeoutMs = opts.timeoutMs ?? ((opts.timeoutSeconds ?? 12) * 1000)
  const retreatAtHealth = opts.retreatAtHealth ?? 10
  const t0 = gameClock.now()
  let killed = 0
  let swings = 0
  let retreated = false
  let readyAt = 0
  let pillared = false

  const pickAndEquip = async () => {
    const w = bestSilverfishWeapon(bot)
    if (!w) return null
    const held = bot.heldItem?.name
    if (held !== w.name) {
      try { await bot.equip(w.item, 'hand') } catch {}
      // В Minecraft 1.21.11 смена предмета в руке сбрасывает таймер заряда удара:
      // бить раньше конца перезарядки нельзя, иначе урон < 8 и разбудит рой!
      readyAt = Math.max(readyAt, gameClock.now() + w.cooldownMs)
    }
    return w
  }

  const initialWeapon = bestSilverfishWeapon(bot)
  if (!initialWeapon || typeof bot?.attack !== 'function') {
    try {
      await (require('../combat') as typeof import('../combat')).fight(session, ctl, {
        target: 'silverfish',
        timeoutSeconds: Math.max(5, Math.ceil(timeoutMs / 1000)),
        retreatAtHealth
      })
    } catch {}
    return { killed: 0, swings: 0, retreated: false, oneShotWeapon: null, hp: Math.round(bot?.health ?? 0) }
  }

  let chosen = await pickAndEquip()
  try {
    while (!ctl.aborted && gameClock.now() - t0 < timeoutMs) {
      const list = nearbySilverfishList(bot, radius)
      if (!list.length) break
      const me = bot.entity?.position
      if (!me) break
      const hp = bot.health ?? 20
      const food = bot.food ?? 20

      // Защита хп: не давать чешуйницам сточить до 5..8 — отъесться заранее (и при рое >=2 встать на столб 2 бл.).
      if (hp <= retreatAtHealth) {
        bot.clearControlStates?.()
        if (!pillared && list.length >= 2 && list[0].position.distanceTo(me) <= 4.5 && canPillarSafe(bot)) {
          pillared = true
          try {
            const build: typeof import('../build') = require('../build')
            await build.towerUp(bot, ctl, 2)
          } catch {}
        }
        if (food < 20 && hasFoodItem(bot)) {
          try { await (require('../actions') as typeof import('../actions')).eat(session, {}) } catch {}
          chosen = await pickAndEquip()
        }
        if ((bot.health ?? 20) <= retreatAtHealth && !pillared && list.length >= 2) {
          retreated = true
          break
        }
      } else if (hp < 16 && food < 19 && hasFoodItem(bot) && list[0].position.distanceTo(me) > 3.6) {
        bot.clearControlStates?.()
        try { await (require('../actions') as typeof import('../actions')).eat(session, {}) } catch {}
        chosen = await pickAndEquip()
        continue
      }

      if (!chosen || (bot.heldItem && bot.heldItem.name !== chosen.name)) {
        chosen = await pickAndEquip()
      }

      const target = list.find(sf => canSeeSilverfish(bot, sf)) || list[0]
      const dist = target.position.distanceTo(me)
      const now = gameClock.now()
      const aim = target.position.offset(0, 0.15, 0)

      if (dist <= 3.1 && now >= readyAt && canSeeSilverfish(bot, target)) {
        bot.clearControlStates?.()
        try {
          await bot.lookAt(aim, true)
          bot.attack(target)
          swings++
          readyAt = gameClock.now() + (chosen ? chosen.cooldownMs : 700)
        } catch {}
        await sleep(120)
        if (!bot.entities?.[target.id] || target.isValid === false) killed++
        continue
      }

      // Подойти к чешуйнице (не в лаву), или чуть отойти пока топор перезаряжается.
      try { await bot.lookAt(aim, true) } catch {}
      if (dist > 2.75) {
        const fx = (target.position.x - me.x) / Math.max(0.01, dist)
        const fz = (target.position.z - me.z) / Math.max(0.01, dist)
        const ahead = me.offset(fx * 0.9, 0, fz * 0.9).floored()
        const lavaAhead = visibleLavaAt(bot, ahead) || visibleLavaAt(bot, ahead.offset(0, -1, 0))
        bot.setControlState?.('back', false)
        bot.setControlState?.('forward', !lavaAhead)
      } else if (dist < 1.35 && now < readyAt && !pillared) {
        bot.setControlState?.('forward', false)
        bot.setControlState?.('back', true)
      } else {
        bot.setControlState?.('forward', false)
        bot.setControlState?.('back', false)
      }
      await sleep(60)
    }
  } finally {
    try { bot.clearControlStates?.() } catch {}
  }

  if (!ctl.aborted && (bot.health ?? 20) < 17 && (bot.food ?? 20) < 19 && hasFoodItem(bot) && nearbySilverfishList(bot, 3.2).length === 0) {
    try { await (require('../actions') as typeof import('../actions')).eat(session, {}) } catch {}
  }
  return { killed, swings, retreated, oneShotWeapon: chosen ? chosen.name : null, hp: Math.round(bot.health ?? 0) }
}

// Сторож чешуйниц и дальних стрелков (скелетов на 9–18 бл., которых 8-блочный nether.guarded не видит — w29 s1/s2)
// на время walkTo внутри nether.guarded: рвёт sub ДО укуса чешуйницы или после первой стрелы скелета.
export async function watchSilverfishWalk (bot, sub, fn: () => Promise<any>) {
  let spotted = false
  let rangedHit = false
  const abortSub = () => {
    if (sub && !sub.aborted) {
      sub.aborted = true
      if (Array.isArray(sub.onAbort)) for (const cb of sub.onAbort) { try { cb() } catch {} }
    }
    try { bot.pathfinder?.setGoal?.(null) } catch {}
  }
  const rangedFar = () => {
    const me = bot?.entity?.position
    if (!me || !bot?.entities) return false
    return (Object.values(bot.entities) as any[]).some((e: any) =>
      e && /^(skeleton|stray|bogged|witch|pillager)$/.test(String(e.name || '')) &&
      e.isValid !== false && e.position && e.position.distanceTo(me) <= 18)
  }
  const onHurt = (e: any) => {
    if (spotted || rangedHit || (sub && sub.aborted) || !bot?.entity || e !== bot.entity) return
    if (hasSilverfishNear(bot, 5.5)) {
      spotted = true
      abortSub()
    } else if (rangedFar()) {
      rangedHit = true
      abortSub()
    }
  }
  const timer = gameClock.setInterval(() => {
    if (spotted || rangedHit || (sub && sub.aborted)) return
    if (hasSilverfishNear(bot, 4.2)) {
      spotted = true
      abortSub()
    }
  }, 80)
  bot.on?.('entityHurt', onHurt)
  try {
    const r = await fn()
    if (spotted) return { ...(r || {}), ok: false, silverfish: true, error: 'чешуйница рядом' }
    if (rangedHit) return { ...(r || {}), ok: false, rangedHit: true, error: 'обстрел стрелка в коридоре' }
    return r
  } finally {
    gameClock.clearInterval(timer)
    bot.removeListener?.('entityHurt', onHurt)
  }
}

// Охрана штрека/ступеньки в крепости (honestBore / toLevel / breakIn):
// если из сломанного заражённого кирпича выскочила чешуйница или ударил моб — немедленно прервать копку,
// добить чешуйниц 1-ударным топором и отъесться.
export async function guardedStrongholdDig<T> (session, ctl, fn: (sub: any) => Promise<T>): Promise<T> {
  const bot = session.bot
  const sub = { aborted: false, onAbort: [] as (() => void)[] }
  let tripped: 'silverfish' | 'hurt' | null = null
  const abortSub = () => {
    if (sub.aborted) return
    sub.aborted = true
    for (const cb of sub.onAbort) { try { cb() } catch {} }
    try { bot.pathfinder?.setGoal?.(null) } catch {}
    try { bot.clearControlStates?.() } catch {}
  }
  const onParentAbort = () => abortSub()
  if (ctl && Array.isArray(ctl.onAbort)) ctl.onAbort.push(onParentAbort)
  const onHurt = (e: any) => {
    if (tripped || sub.aborted || !bot.entity || e !== bot.entity) return
    tripped = hasSilverfishNear(bot, 6) ? 'silverfish' : 'hurt'
    abortSub()
  }
  const timer = gameClock.setInterval(() => {
    if (tripped || sub.aborted) return
    if (hasSilverfishNear(bot, 5.0)) {
      tripped = 'silverfish'
      abortSub()
    }
  }, 100)
  bot.on?.('entityHurt', onHurt)
  let res: T
  try {
    res = await fn(sub)
  } finally {
    gameClock.clearInterval(timer)
    bot.removeListener?.('entityHurt', onHurt)
  }
  if (!ctl.aborted && (tripped === 'silverfish' || hasSilverfishNear(bot, 5.5))) {
    try { await clearSilverfish(session, ctl, { target: 'silverfish', timeoutSeconds: 12, retreatAtHealth: 10 }) } catch {}
  } else if (!ctl.aborted && tripped === 'hurt') {
    const combat: typeof import('../combat') = require('../combat')
    const foe = combat.nearestHostile(bot, 6)
    if (foe && foe.name === 'silverfish') {
      try { await clearSilverfish(session, ctl, { target: 'silverfish', timeoutSeconds: 12, retreatAtHealth: 10 }) } catch {}
    } else if (foe) {
      try { await combat.fight(session, ctl, { target: '#' + foe.id, timeoutSeconds: 15, retreatAtHealth: 11, clearArea: 0 }) } catch {}
    }
    if ((bot.health ?? 20) < 16 && (bot.food ?? 20) < 19 && hasFoodItem(bot)) {
      try { await (require('../actions') as typeof import('../actions')).eat(session, {}) } catch {}
    }
  }
  return res
}

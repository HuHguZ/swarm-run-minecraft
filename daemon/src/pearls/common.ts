'use strict'
import * as gameClock from '../game-clock'
import { goals } from 'mineflayer-pathfinder'
import { sleep, stuckGuard } from '../movement'
import { countOf, equipBestTool, missingHarvestTool } from '../items'
import { canSeePoint } from '../perception'

const SWING_MS = 650
// Удар-вызов из окопа: спокойный эндермен до стольких блоков от ямы (ферма
// 29.09, foxhole-3 с радиусом 10: ни одного вызова за 4 прогона — в 10 блоках
// никого, а в 24 — от 1 до 7).
const POKE_R = 16
// Что эндермен уносит (tags/block/enderman_holdable 1.21.11, те, что бывают у ямы).
const HOLDABLE = /^(warped_nylium|crimson_nylium|grass_block|dirt|coarse_dirt|podzol|mycelium|rooted_dirt|moss_block|mud|sand|red_sand|gravel|clay|warped_roots|crimson_roots|warped_fungus|crimson_fungus)$/
// Кого обходить на охоте за жемчугом: спокойные эндермены нейтральны, а обход
// всех враждебных делал клетки леса «дорогими» — путь к месту окопа выходил
// partial (ферма 29.09).
const FOX_AVOID = new Set(['hoglin', 'zoglin', 'piglin_brute', 'ghast', 'magma_cube', 'blaze', 'wither_skeleton', 'skeleton', 'creeper', 'zombie', 'husk', 'spider', 'witch', 'slime'])

function clamp (v, lo, hi) { return Math.max(lo, Math.min(hi, v)) }
const log = (what, o) => console.log('[pearls]', what, JSON.stringify(o))

function meta (bot, e, key) {
  try {
    const keys = bot.registry.entitiesByName[e.name].metadataKeys
    const i = keys.indexOf(key)
    return i >= 0 ? e.metadata[i] : undefined
  } catch { return undefined }
}

const seesMob = (bot, e, frac = 0.55) => canSeePoint(bot, e.position.offset(0, (e.height || 1.8) * frac, 0))
// S1f (аудит S10 №20): эндермены, зомби-пиглины и прочие в решениях охоты — только известные телу (видимые/слышимые: eyes.knownEntities).
const ents = (bot): any[] => (require('../perception/eyes') as typeof import('../perception/eyes')).knownEntities(bot)

// xz — цель по горизонтали (GoalNearXZ): жемчуг на крыше окопа (на 2 выше пола) GoalNear(…, 0) не достигался никогда.
async function walkTo (bot, ctl, target, range, ms, stopIf = null, xz = false) {
  const guard = stuckGuard(bot, ctl, 8000)
  let timer = null
  let poll = null
  try {
    await Promise.race([
      bot.pathfinder.goto(xz ? new goals.GoalNearXZ(target.x, target.z, range) : new goals.GoalNear(target.x, target.y, target.z, range)),
      guard.promise,
      new Promise<any>((_resolve, reject) => { timer = gameClock.setTimeout(() => reject(new Error('время вышло')), Math.max(500, ms)) }),
      new Promise<any>((_resolve, reject) => { if (stopIf) poll = gameClock.setInterval(() => { try { if (stopIf()) reject(new Error('опасность рядом')) } catch {} }, 250) })
    ])
    return { ok: true }
  } catch (e) {
    try { bot.pathfinder.setGoal(null) } catch {}
    return { ok: false, error: e.message }
  } finally {
    guard.stop()
    if (timer) gameClock.clearTimeout(timer)
    if (poll) gameClock.clearInterval(poll)
  }
}

async function pickUp (bot, ctl, radius, ms, mode?: 'barter') {
  if (mode === 'barter') {
    // W129/s2: прямой бартер ходил за только что выброшенными стопками.
    // Запасы пересчитываем после каждого подбора, как при очистке сумки.
    const drops: typeof import('../drops') = require('../drops')
    const pack: typeof import('../pack') = require('../pack')
    const match = (entity, stack) => {
      if (pack.ignoreDrop(bot, entity)) return false
      const name = stack?.name
      if (!name) return true
      const bag = bot.inventory.items()
      if (BARTER_FILLER_RE.test(name)) return bag.reduce((n, it) => n + (BARTER_FILLER_RE.test(it.name) ? it.count : 0), 0) < 64
      if (name === 'spectral_arrow') return countOf(bot, name) < 32
      return !isBarterJunkItem(name, bag.some(it => /^(flint_and_steel|fire_charge|flint)$/.test(it.name)), bot)
    }
    const onStack = async ({ stack, e }) => {
      if (!stack || pack.fits(bot, stack.name)) return 'go'
      const room = await pack.makeRoom(bot, { slots: 1, forItem: stack.name, away: e.position, ctl })
      return room.freed ? 'go' : 'skip'
    }
    return drops.collect(bot, ctl, { radius, timeoutMs: ms, match, onStack })
  }
  const { collectNearbyDrops }: typeof import('../actions') = require('../actions')
  return collectNearbyDrops(bot, ctl, { radius, timeoutMs: ms })
}

// ------------------------------------------------------------------ hunt

// Укрытие буквой «Г»: шахта 1x1 в три блока и штрек 1x2 в два блока от её дна.
// Просто яма не держит: pathfinder моба считает клетку ямы проходимой (над ней
// небо, высоты хватает), эндермен спрыгивает в неё прямо на бота и бьёт
// (прогон 2026-09-25: «NeuroNether was slain by Enderman» из ямы в 2 блока).
// В штрек высотой 2 он (2.9) не влезает, со дна шахты до бота 2 блока —
// дальше его 1.43 по оси; меч от глаз до его коробки достаёт на 1.7.
const CARDINAL = [[1, 0], [-1, 0], [0, 1], [0, -1]]

async function digCell (bot, mcData, c) {
  const b = bot.blockAt(c)
  if (!b) return 'мир не прогружен'
  if (b.boundingBox === 'empty' && !/lava|water/.test(b.name)) return null
  if (/lava|water/.test(b.name) || b.name === 'bedrock') return `на пути ${b.name}`
  const problem = missingHarvestTool(bot, b, mcData)
  if (problem) return problem
  try { await equipBestTool(bot, b); await bot.dig(b) } catch (e) { return e.message }
  return null
}

function hazardNear (bot, c) {
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 2; dy++) {
      for (let dz = -1; dz <= 1; dz++) {
        const b = bot.blockAt(c.offset(dx, dy, dz))
        if (b && /lava|water/.test(b.name)) return b.name
      }
    }
  }
  return null
}

async function stepInto (bot, cell) {
  const target = cell.offset(0.5, 0, 0.5)
  const t0 = gameClock.now()
  try {
    while (gameClock.now() - t0 < 2000 && bot.entity.position.floored().distanceTo(cell) >= 0.5) {
      await bot.lookAt(target.offset(0, 1.6, 0), true)
      bot.setControlState('forward', true)
      await sleep(50)
    }
  } finally { bot.setControlState('forward', false) }
  await sleep(250)
  return bot.entity.position.floored().equals(cell)
}

// План норы ДО того, как злить (лаборатория 2026-09-27, прогон 2: злой
// эндермен пришёл, пока тело искало, куда копать штрек, — «slain by Enderman»
// за 22 с). Шахта глубиной 3 (или 4, если на 3 потолка штрека нет): клетки
// шахты — твёрдые, копаемые, без жидкости рядом; штрек 2 клетки в сторону —
// копаемые или воздух, над обеими твёрдый потолок. null — здесь норы не будет.
function solidAt (bot, p) { const b = bot.blockAt(p); return !!b && b.boundingBox === 'block' }
function diggable (bot, mcData, p) {
  const b = bot.blockAt(p)
  if (!b) return false
  if (b.boundingBox === 'empty') return !/lava|water/.test(b.name)
  if (b.name === 'bedrock' || /lava|water/.test(b.name)) return false
  return !missingHarvestTool(bot, b, mcData)
}

// W32 (w31-l3-fullrun slot-4: выкопал 13 золотых блоков и выторговал 99 слитков пиглинам, но 36/36 слотов забились
// бартерным мусором — ВСЕ выпавшие жемчужины и огнестойкость остались лежать на полу!):
// мгновенный сброс бартерного мусора прямо во время бартера (перед броском золота, в цикле ожидания и перед подбором).
const BARTER_KEEP_RE = /^(ender_pearl|ender_eye|blaze_rod|blaze_powder|potion|splash_potion|lingering_potion|obsidian|string|fire_charge|flint_and_steel|flint|gold_ingot|gold_block|gold_nugget|raw_gold|iron_ingot|iron_block|raw_iron|diamond|emerald|water_bucket|bucket|lava_bucket|shield|bow|crossbow|arrow|crafting_table|furnace|torch|stick|wheat|golden_(helmet|chestplate|leggings|boots))$|_(pickaxe|sword|axe|shovel|bed|planks|log|stem|hyphae)$|^(cooked_|bread$|steak$|apple$|golden_apple$|enchanted_golden_apple$|carrot$|golden_carrot$|baked_potato$|melon_slice$|mushroom_stew$|rabbit_stew$|suspicious_stew$|sweet_berries$|glow_berries$|beetroot$|beetroot_soup$|pumpkin_pie$|cookie$)/
const BARTER_JUNK_TIER1_RE = /^(leather|quartz|nether_brick|nether_bricks|soul_sand|soul_soil|crying_obsidian|magma_cream|enchanted_book|iron_nugget|dried_ghast|iron_boots|rotten_flesh|bone|spider_eye|gunpowder|basalt|smooth_basalt|polished_blackstone_bricks|cracked_polished_blackstone_bricks|chiseled_polished_blackstone|magma_block|nether_wart_block|warped_wart_block|lantern|chain|leaf_litter|wheat_seeds|beetroot_seeds|sand|sandstone|dirt|tuff|andesite|diorite|granite)$/
const BARTER_FILLER_RE = /^(blackstone|netherrack|cobbled_deepslate|cobblestone)$/

function barterFreeSlots (bot): number {
  if (typeof bot?.inventory?.emptySlotCount === 'function') {
    try { return bot.inventory.emptySlotCount() } catch {}
  }
  const items = bot?.inventory?.items?.() || []
  return Math.max(0, 36 - items.length)
}

function isBarterJunkItem (name: string, hasLighter: boolean, bot?: any, removing = 0): boolean {
  if (!name || BARTER_KEEP_RE.test(name)) return false
  if (name === 'iron_nugget' && bot) {
    const ingots = countOf(bot, 'iron_ingot') + 9 * countOf(bot, 'iron_block')
    return countOf(bot, 'iron_nugget') - removing >= Math.max(0, 3 - ingots) * 9
  }
  if (BARTER_JUNK_TIER1_RE.test(name)) return true
  if (name === 'gravel' && hasLighter) return true
  return false
}

async function dropBarterJunk (bot, minFree = 6, opts: { awayFrom?: any, maxDrops?: number } = {}): Promise<string[]> {
  if (!bot?.inventory || typeof bot.inventory.items !== 'function') return []
  if (barterFreeSlots(bot) >= minFree) return []
  const maxDrops = opts.maxDrops ?? 16
  const items0 = () => (bot.inventory.items() || []) as any[]
  const hasLighter = () => items0().some(i => /^(flint_and_steel|fire_charge|flint)$/.test(i.name || ''))
  const dropped: string[] = []
  let turned = false
  const turnAway = async () => {
    if (turned || !bot.entity) return
    turned = true
    try {
      if (opts.awayFrom && bot.entity.position && typeof bot.lookAt === 'function') {
        const me = bot.entity.position
        const dx = me.x - opts.awayFrom.x, dz = me.z - opts.awayFrom.z
        const L = Math.hypot(dx, dz) || 1
        const awayPos = typeof me.offset === 'function'
          ? me.offset((dx / L) * 4, 1.3, (dz / L) * 4)
          : { x: me.x + (dx / L) * 4, y: me.y + 1.3, z: me.z + (dz / L) * 4 }
        await bot.lookAt(awayPos, true)
      } else if (typeof bot.look === 'function' && Number.isFinite(bot.entity.yaw)) {
        await bot.look(bot.entity.yaw + Math.PI, 0.15, true)
      }
    } catch {}
  }
  const tossOne = async (it: any) => {
    if (!it || BARTER_KEEP_RE.test(it.name || '')) return false
    await turnAway()
    try {
      if (typeof bot.tossStack === 'function') await bot.tossStack(it)
      else if (typeof bot.toss === 'function') await bot.toss(it.type, it.metadata ?? null, it.count)
      else return false
      dropped.push(`${it.name}×${it.count ?? 1}`)
      return true
    } catch { return false }
  }
  // Tier 1: pure barter/nether junk stacks first (never drops pearls, FR potions, obsidian, string, fire_charge, gold, tools, food, armor).
  for (const it of items0().slice()) {
    if (barterFreeSlots(bot) >= minFree || dropped.length >= maxDrops) break
    if (!isBarterJunkItem(it.name, hasLighter(), bot, it.count)) continue
    await tossOne(it)
  }
  // Tier 2: excess spectral_arrow (> 32 kept) and excess filler blocks (> 64 total filler kept).
  if (barterFreeSlots(bot) < minFree && dropped.length < maxDrops) {
    const specStacks = items0().filter(i => i.name === 'spectral_arrow').sort((a, b) => (a.count || 0) - (b.count || 0))
    let specTotal = specStacks.reduce((n, i) => n + (i.count || 0), 0)
    for (const it of specStacks) {
      if (barterFreeSlots(bot) >= minFree || dropped.length >= maxDrops) break
      if (specTotal - (it.count || 0) < 32) continue
      if (await tossOne(it)) specTotal -= (it.count || 0)
    }
  }
  if (barterFreeSlots(bot) < minFree && dropped.length < maxDrops) {
    const fillerStacks = items0().filter(i => BARTER_FILLER_RE.test(i.name || ''))
      .sort((a, b) => (a.name === 'netherrack' ? 0 : 1) - (b.name === 'netherrack' ? 0 : 1) || (a.count || 0) - (b.count || 0))
    let fillerTotal = fillerStacks.reduce((n, i) => n + (i.count || 0), 0)
    for (const it of fillerStacks) {
      if (barterFreeSlots(bot) >= minFree || dropped.length >= maxDrops) break
      if (fillerTotal - (it.count || 0) < 64) continue
      if (await tossOne(it)) fillerTotal -= (it.count || 0)
    }
  }
  if (dropped.length) log('dropBarterJunk', { free: barterFreeSlots(bot), dropped })
  return dropped
}

export {
  SWING_MS, POKE_R, HOLDABLE, FOX_AVOID, clamp, log, meta, seesMob, ents, walkTo, pickUp, CARDINAL, digCell,
  hazardNear, stepInto, solidAt, diggable, barterFreeSlots, isBarterJunkItem, dropBarterJunk
}

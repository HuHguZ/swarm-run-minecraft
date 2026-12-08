'use strict'
import * as pack from '../pack'
import * as armorMod from '../armor'
import * as itemsMod from '../items'
import { count } from './common'

// ------------------------------------------------------------------ ценность

// Что брать из сундука и зачем — для победы в игре, а не «всё подряд».
const WANT = [
  [/^enchanted_golden_apple$/, 10, 'зачарованное золотое яблоко: сопротивление и поглощение — переживёт дракона'],
  [/^golden_apple$/, 9, 'золотое яблоко: реген и поглощение — спасает в бою и в лаве'],
  [/^totem_of_undying$/, 10, 'тотем: одна смерть отменяется'],
  [/^(diamond|diamond_block)$/, 9, 'алмазы: кирка на обсидиан, меч, броня'],
  [/^obsidian$/, 9, 'обсидиан: рамка портала в Ад (10 штук)'],
  [/^(flint_and_steel|fire_charge)$/, 9, 'зажечь портал в Ад'],
  [/^(ender_pearl|ender_eye)$/, 9, 'жемчуг: глаза Края — найти крепость и портал'],
  [/^(blaze_rod|blaze_powder)$/, 9, 'огненный порошок: глаза Края'],
  [/^elytra$/, 9, 'элитры'],
  [/^(bucket|water_bucket|lava_bucket)$/, 8, 'ведро: вода от падения и лавы, обсидиан из лавы'],
  [/^enchanted_book$/, 8, 'книга с чарами: на наковальне — защита, острота, эффективность'],
  [/^(iron_ingot|iron_block|raw_iron|iron_nugget)$/, 8, 'железо: ведро, щит, броня, кирка'],
  [/^(gold_ingot|gold_block|raw_gold|gold_nugget)$/, 7, 'золото: бартер с пиглинами (жемчуг), золотой шлем от пиглинов'],
  [/^(netherite_ingot|netherite_scrap|ancient_debris|netherite_upgrade_smithing_template)$/, 7, 'незерит — лучшая броня'],
  [/^(arrow|spectral_arrow|tipped_arrow)$/, 7, 'стрелы: кристаллы Края и дракон'],
  [/^(tnt|gunpowder)$/, 6, 'взрывчатка; порох — фейерверки для элитр'],
  [/^saddle$/, 6, 'седло: лошадь — втрое быстрее по миру'],
  [/^(emerald|emerald_block)$/, 6, 'изумруды: торговля с жителями (стрелы, броня, книги)'],
  [/^experience_bottle$/, 6, 'опыт на зачарование'],
  [/^magma_cream$/, 6, 'огнестойкость: Ад и лава'],
  [/^(golden_carrot|glistering_melon_slice)$/, 6, 'лучшая еда / зелье лечения'],
  [/^lapis_lazuli$/, 5, 'лазурит: стол зачарований'],
  [/^nether_wart$/, 5, 'нарост: основа зелий'],
  [/^(bread|cooked_[a-z_]+|baked_potato|apple|carrot|potato|beetroot|melon_slice|glow_berries|sweet_berries|pumpkin_pie|cookie|dried_kelp|mushroom_stew|beetroot_soup|rabbit_stew|wheat|hay_block|suspicious_stew)$/, 5, 'еда'],
  [/^(coal|charcoal|coal_block)$/, 4, 'уголь: факелы и печь'],
  [/^(crying_obsidian)$/, 3, 'якорь возрождения в Аду (для рамки портала не годится)'],
  [/^(filled_map)$/, 5, 'карта: крестик — клад (железо, TNT, изумруды)'],
  [/^(compass)$/, 3, 'компас'],
  [/^(string)$/, 3, 'нитки: лук, шерсть на кровать'],
  [/^(name_tag)$/, 2, 'бирка — слот дешёвый'],
  [/^(flint|feather)$/, 2, 'стрелы'],
  [/^(redstone|quartz|glowstone_dust|amethyst_shard)$/, 2, 'материал']
]
const LEAVE = /^(rotten_flesh|bone|bone_block|spider_eye|poisonous_potato|[a-z_]*_seeds|sand|red_sand|gravel|paper|book|moss_block|bamboo|pumpkin|music_disc_[a-z0-9_]+|disc_fragment_5|[a-z_]*horse_armor|[a-z_]*nautilus_armor|[a-z_]*_armor_trim_smithing_template|[a-z_]*banner_pattern|lodestone|bell|light_weighted_pressure_plate|clock|candle|sculk[a-z_]*|leather|lead|goat_horn|dark_oak_log|tripwire_hook|iron_chain|chain|echo_shard|soul_torch|resin_clump|bundle|[a-z_]*_sapling|stick|gilded_blackstone|rail|powered_rail|detector_rail|activator_rail|torch|prismarine_crystals|heart_of_the_sea|piglin_banner_pattern|potion)$/

const TIER = { wooden: 1, golden: 1, stone: 2, copper: 2, iron: 3, diamond: 4, netherite: 5 }
const ARMOR_TIER = { leather: 1, golden: 2, copper: 2, chainmail: 3, iron: 4, diamond: 5, netherite: 6 }

const GOOD_POTIONS = new Set([
  'fire_resistance', 'long_fire_resistance',
  'healing', 'strong_healing',
  'regeneration', 'long_regeneration', 'strong_regeneration',
  'swiftness', 'long_swiftness', 'strong_swiftness',
  'strength', 'long_strength', 'strong_strength',
  'slow_falling', 'long_slow_falling',
  'turtle_master', 'long_turtle_master', 'strong_turtle_master'
])

function allOwnedGear (bot) {
  const seen = new Set()
  const out = []
  const add = it => {
    if (!it) return
    const k = it.slot != null ? `s:${it.slot}` : it
    if (seen.has(k)) return
    seen.add(k)
    out.push(it)
  }
  for (const it of (bot.inventory?.items?.() || [])) add(it)
  for (const s of [5, 6, 7, 8, 45]) add(bot.inventory?.slots?.[s])
  return out
}

function bestTier (bot, kind) {
  let t = 0
  for (const it of allOwnedGear(bot)) {
    const m = it.name.match(/^([a-z]+)_([a-z]+)$/)
    if (!m || m[2] !== kind) continue
    t = Math.max(t, (kind === 'helmet' || kind === 'chestplate' || kind === 'leggings' || kind === 'boots' ? ARMOR_TIER : TIER)[m[1]] || 0)
  }
  return t
}

function readItemEnchants (bot, it): Record<string, number> {
  const out: Record<string, number> = {}
  if (!it) return out
  try {
    const comp = it.componentMap?.get?.('enchantments') ||
      it.componentMap?.get?.('stored_enchantments') ||
      (Array.isArray(it.components) ? it.components.find(c => c?.type === 'enchantments' || c?.type === 'stored_enchantments') : null)
    const d = comp && comp.data
    const list = (d && (d.enchantments || (Array.isArray(d) ? d : null))) || null
    if (Array.isArray(list)) {
      const reg = bot?.registry?.enchantments
      for (const x of list) {
        if (!x) continue
        const id = x.id ?? x.enchantment
        const n = typeof id === 'number'
          ? (reg?.[id]?.name || `id:${id}`)
          : String(id || '').replace(/^minecraft:/, '')
        const lvl = Number(x.level ?? x.lvl ?? 1)
        if (n && lvl > 0) out[n] = Math.max(out[n] || 0, lvl)
      }
    }
  } catch {}
  try {
    if (it.ench && typeof it.ench === 'object') {
      for (const [k, v] of Object.entries(it.ench)) {
        const n = String(k).replace(/^minecraft:/, '')
        const lvl = Number(v)
        if (n && lvl > 0) out[n] = Math.max(out[n] || 0, lvl)
      }
    }
  } catch {}
  try {
    if (!Object.keys(out).length && Array.isArray(it.enchants)) {
      for (const e of it.enchants) {
        const n = String(e?.name || '').replace(/^minecraft:/, '')
        const lvl = Number(e?.lvl ?? e?.level ?? 0)
        if (n && lvl > 0) out[n] = Math.max(out[n] || 0, lvl)
      }
    }
  } catch {}
  return out
}

function enchantsOf (bot, it) {
  const map = readItemEnchants(bot, it)
  return Object.entries(map).map(([n, lvl]) => `${n}${lvl > 1 ? ' ' + lvl : ''}`)
}

function readPotionEffect (it): string {
  if (!it) return ''
  try {
    const comp = it.componentMap?.get?.('potion_contents') ||
      (Array.isArray(it.components) ? it.components.find(c => c?.type === 'potion_contents') : null)
    const d = comp && comp.data
    const raw = d?.potion ?? d?.potionId ?? it.potion ?? it.nbt?.value?.Potion?.value ?? ''
    return String(raw || '').replace(/^minecraft:/, '')
  } catch { return '' }
}

// Решение по одному предмету: { take, prio, why }.
function decide (bot, it, ctx: any = {}) {
  const name = it.name
  const enchMap = readItemEnchants(bot, it)
  const ench = Object.entries(enchMap).map(([n, lvl]) => `${n}${lvl > 1 ? ' ' + lvl : ''}`)
  // Полезные зелья (огнестойкость из бастиона/руин, лечение, скорость и т.д.) — до фильтра LEAVE.
  if (name === 'potion' || name === 'splash_potion' || name === 'lingering_potion') {
    const pot = readPotionEffect(it)
    if (/fire_resistance/.test(pot)) {
      return { take: true, prio: 9, why: `зелье огнестойкости (${pot}): Ад, лава и ифриты` }
    }
    if (GOOD_POTIONS.has(pot)) {
      return { take: true, prio: 7, why: `полезное зелье (${pot})` }
    }
    return { take: false, prio: 0, why: 'бесполезное зелье' }
  }
  // Инструменты, оружие, броня — с учётом чар 1.21.11 (armor.score / items.weaponScore) и золота от пиглинов.
  const gear = name.match(/^([a-z]+)_(pickaxe|axe|shovel|sword|spear|helmet|chestplate|leggings|boots|hoe)$/)
  if (gear) {
    const [, mat, kind] = gear
    if (kind === 'hoe') return { take: false, prio: 0, why: 'мотыга не нужна' }
    const isArmor = ['helmet', 'chestplate', 'leggings', 'boots'].includes(kind)
    const owned = allOwnedGear(bot)
    if (isArmor) {
      const cand = armorMod.score(it, bot)
      const candEff = cand ? cand.eff : (ARMOR_TIER[mat] || 0)
      const bestOwnedEff = owned
        .filter(o => o.name.endsWith(`_${kind}`))
        .reduce((m, o) => Math.max(m, armorMod.score(o, bot)?.eff || 0), 0)
      const bestGoldSlotEff = owned
        .filter(o => o.name === `golden_${kind}`)
        .reduce((m, o) => Math.max(m, armorMod.score(o, bot)?.eff || 0), 0)
      const ownsAnyGold = owned.some(o => /^golden_(helmet|chestplate|leggings|boots)$/.test(o.name))
      if (mat === 'golden' && !ctx.gold && !ownsAnyGold) {
        ctx.gold = true
        return { take: true, prio: ench.length ? 8 : 7, why: `золотая броня${ench.length ? ' с чарами (' + ench.join(', ') + ')' : ''}: хоть одна часть — и пиглины не нападают (бартер за жемчуг)` }
      }
      if (candEff > bestOwnedEff + 1e-6) {
        return { take: true, prio: 8, why: `броня лучше своей (${mat}, eff ${candEff.toFixed(1)} против ${bestOwnedEff.toFixed(1)})${ench.length ? ', чары: ' + ench.join(', ') : ''}` }
      }
      // Зачарованное золото для Ада (Fire Prot / Prot / FF / Soul Speed) лучше имеющегося золота в этом слоте.
      if (mat === 'golden' && ench.length && candEff > bestGoldSlotEff + 1e-6) {
        return { take: true, prio: 8, why: `золотая броня с чарами лучше прежней золотой (${ench.join(', ')}, eff ${candEff.toFixed(1)})` }
      }
      const tier = ARMOR_TIER[mat] || 0
      if (ench.length && tier >= 3) return { take: true, prio: 5, why: `с чарами: ${ench.join(', ')}` }
      return { take: false, prio: 0, why: `не лучше своего (${mat})` }
    }
    const tier = TIER[mat] || 0
    if (kind === 'sword' || kind === 'spear' || kind === 'axe') {
      const candSc = itemsMod.weaponScore(bot, it)
      const ownedBest = itemsMod.bestWeapon(bot)
      const bestSc = ownedBest ? itemsMod.weaponScore(bot, ownedBest) : 0
      if (candSc > bestSc + 1e-6) {
        return { take: true, prio: ench.length ? 8 : 7, why: `оружие лучше своего (${name}, score ${candSc.toFixed(1)} против ${bestSc.toFixed(1)})${ench.length ? ', чары: ' + ench.join(', ') : ''}` }
      }
      if (kind === 'axe') {
        const haveAxe = bestTier(bot, 'axe')
        if (tier > haveAxe) return { take: true, prio: 7, why: `топор лучше моего (${mat} против ${haveAxe ? 'уровня ' + haveAxe : 'ничего'})${ench.length ? ', чары: ' + ench.join(', ') : ''}` }
      }
      if (ench.length && tier >= 3) return { take: true, prio: 5, why: `с чарами: ${ench.join(', ')}` }
      return { take: false, prio: 0, why: `не лучше своего (${mat})` }
    }
    // pickaxe, shovel
    const have = bestTier(bot, kind)
    if (tier > have) return { take: true, prio: 7, why: `инструмент лучше моего (${mat} против ${have ? 'уровня ' + have : 'ничего'})${ench.length ? ', чары: ' + ench.join(', ') : ''}` }
    if (tier === have && ench.length) {
      const candSum = Object.values(enchMap).reduce((s, n) => s + n, 0)
      const bestOwnedSum = owned
        .filter(o => o.name === name)
        .reduce((m, o) => Math.max(m, Object.values(readItemEnchants(bot, o)).reduce((s, n) => s + n, 0)), 0)
      if (candSum > bestOwnedSum) return { take: true, prio: 7, why: `инструмент с лучшими чарами: ${ench.join(', ')}` }
    }
    if (ench.length && tier >= 3) return { take: true, prio: 5, why: `с чарами: ${ench.join(', ')}` }
    return { take: false, prio: 0, why: `не лучше своего (${mat})` }
  }
  if (name === 'mace') {
    const candSc = itemsMod.weaponScore(bot, it)
    const ownedBest = itemsMod.bestWeapon(bot)
    const bestSc = ownedBest ? itemsMod.weaponScore(bot, ownedBest) : 0
    if (!count(bot, 'mace') || candSc > bestSc + 1e-6 || ench.length) {
      return { take: true, prio: 8, why: `булава${ench.length ? ' (' + ench.join(', ') + ')' : ''}` }
    }
    return { take: false, prio: 0, why: 'такая уже есть' }
  }
  if (/^(bow|crossbow|trident|fishing_rod|shield)$/.test(name)) {
    const have = count(bot, name)
    if (!have || ench.length) return { take: true, prio: 7, why: name === 'bow' || name === 'crossbow' ? 'стрельба по кристаллам Края' : name === 'shield' ? 'щит' : 'пригодится' }
    return { take: false, prio: 0, why: 'такой уже есть' }
  }
  for (const [re, prio, why] of (WANT as any)) {
    if (re.test(name)) {
      if (name === 'enchanted_book' && ench.length) return { take: true, prio, why: `${why} (${ench.join(', ')})` }
      return { take: true, prio, why }
    }
  }
  if (LEAVE.test(name)) return { take: false, prio: 0, why: 'хлам для победы' }
  const w = pack.worth(name)
  if (w >= 2) return { take: true, prio: 3, why: 'материал' }
  if (w === 0) return { take: false, prio: 0, why: 'хлам' }
  return { take: bot.inventory.emptySlotCount() > 8, prio: 1, why: 'мелочь — если есть место' }
}

function merge (out, r) {
  for (const [k, v] of (Object.entries(r.took || {}) as [string, any][])) out.took[k] = (out.took[k] || 0) + v
  Object.assign(out.why, r.why || {})
  for (const [k, v] of (Object.entries(r.left || {}) as [string, any][])) out.left[k] = (out.left[k] || 0) + v
}

// Взятое за весь заход к сундуку — по рюкзаку: под водой первый нырок открывает и берёт, сторож воздуха рвёт его, и в итог
// последнего (сундук уже без ценного) это не попадало (ферма 14.10, корабль −1,53,13: железо 6 + 10 самородков и карта в
// рюкзаке, «взял: —»). Только то, что decide берёт (доски с копки — нет).
function bagCounts (bot) {
  const m = {}
  for (const it of bot.inventory.items()) m[it.name] = (m[it.name] || 0) + it.count
  return m
}
function bagGain (bot, before) {
  const gain = {}
  for (const [k, n] of (Object.entries(bagCounts(bot)) as [string, number][])) {
    const d = n - (before[k] || 0)
    if (d > 0 && decide(bot, { name: k, count: d }, {}).take) gain[k] = d
  }
  return gain
}
function withGain (bot, before, r) {
  const gain = bagGain(bot, before)
  return Object.keys(gain).length > Object.keys((r && r.took) || {}).length ? { ...r, took: gain } : r
}

export { decide, merge, bagCounts, bagGain, withGain, readItemEnchants, readPotionEffect }

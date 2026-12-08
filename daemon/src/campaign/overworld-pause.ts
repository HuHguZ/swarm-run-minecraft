import type { Observation } from '../environments/mineflayer'

// Retry metadata only: never a planner fact or evidence of useful progress.
export function overworldPauseCause(observation: Observation): string {
  // Keep regexes inside the function so source-extracting VM tests (declarationsOf) remain self-contained.
  const relevantItem = /(_pickaxe|_sword|_axe|_shovel|_helmet|_chestplate|_leggings|_boots|_bed|_wool|_log|_stem|_planks|bucket|^flint|^fire_charge|^iron_|^raw_iron|^gold_|^raw_gold|^diamond|^obsidian|^coal$|^charcoal$|^cobblestone$|^cobbled_deepslate$|^blackstone$|^gravel$|^crafting_table$|^furnace$|^stick$|^torch$|^shield$|^bow$|arrow$|^ender_|^blaze_|^bread$|^wheat$|^hay_block$|^cooked_|^(beef|porkchop|mutton|chicken|rabbit|cod|salmon|apple|carrot|baked_potato|melon_slice|sweet_berries|golden_apple|golden_carrot)$|potion$)/
  const significantAction = /^(shore|flee|refuge|escape|box|climb|water|burrow|shelter)/i
  const state: any = observation.state, sit: any = observation.situation || {}, known: any = observation.known || {}
  const inventory = Object.entries(state.inventory || {})
    .filter(([name, n]) => Number(n) > 0 && relevantItem.test(name))
    .sort(([a], [b]) => a.localeCompare(b))
  const places = Object.entries(known).filter(([, p]: any) => p && Number.isFinite(p.x) && Number.isFinite(p.z) &&
    (!p.dimension || p.dimension === 'overworld')).sort(([a], [b]) => a.localeCompare(b))
    .map(([name, p]: any) => [name, p.x, p.y ?? null, p.z])
  // Gameplay-aligned HP/food bands (18+ = regen, 7-17 = sprint/no-regen, <=6 = no-sprint):
  // prevents 1-point hunger ticks (20->19) or regen ticks (19.5->20) from thrashing paused strategies.
  const hp = Number(state.health ?? 20)
  const food = Number(state.food ?? 20)
  const hpBand = hp >= 16 ? 3 : hp >= 11 ? 2 : hp >= 6 ? 1 : 0
  const foodBand = food >= 18 ? 3 : food >= 13 ? 2 : food >= 7 ? 1 : 0
  const threat = Number(state.tactics?.threatLevel ?? 0) >= 2 ? 2 : 0
  const rawAction = typeof state.tactics?.action === 'string' ? state.tactics.action : null
  const action = rawAction && significantAction.test(rawAction) ? rawAction : null
  return JSON.stringify([state.dimension, inventory, hpBand, foodBand, places,
    !!sit.night, !!sit.dusk, !!sit.surface, !!sit.inWater, !!sit.inLava, !!sit.onFire, !!sit.buried,
    threat, action,
    sit.work ? [!!sit.work.floor, !!sit.work.roof, sit.work.walls, !!sit.work.sealed] : null])
}

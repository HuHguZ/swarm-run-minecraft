// В 1.21.11 эти варианты дают четыре доски (gamedata.fixPlanks).
// mushroom_stem не годится, а у бамбукового блока отдельный рецепт на две доски.
export const WOOD_FOR_PLANKS = /^(?:stripped_)?(?:(?:oak|spruce|birch|jungle|acacia|dark_oak|pale_oak|mangrove|cherry)_(?:log|wood)|(?:crimson|warped)_(?:stem|hyphae))$/
export const WOOD_AND_PLANKS = new RegExp(WOOD_FOR_PLANKS.source + '|_planks$')

export function plankItem(wood: string): string {
  return wood.replace(/^stripped_/, '').replace(/_(log|stem|wood|hyphae)$/, '_planks')
}

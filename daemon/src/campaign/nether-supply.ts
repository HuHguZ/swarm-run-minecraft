import { WOOD_FOR_PLANKS, plankItem } from './wood'

/** Repeating an observed trip without its provisions risks paying both legs again.
 * FindFood succeeds at three travel rations; a partial refill buys a share of the trip. */
export function foodReturnMissing(food: number): number {
  return Math.max(0, 1 - food / 3)
}

export function foodReturnNeeded(food: number, health: number, hunger: number): boolean {
  return food <= 0 || (food < 2 && (health < 16 || hunger < 14))
}

export function deepFoodAscentSeconds(y: number): number {
  return y < 10 ? (64 - y) * 2.5 : 0
}

export interface NetherSupplyState {
  dimension: string
  health: number
  inventory: Record<string, number>
  pickSwings: number
  /** Увиденные глазами стебли (nether-forest.js «стебли (ад)») в пределах хода — куда идти за деревом, если рядом не видно. */
  woodAt?: { x: number; y: number; z: number } | null
  /** Текущая позиция тела (для оценки прогресса goto к кешированному стеблю). */
  pos?: { x: number; y: number; z: number } | null
}
export interface NetherSupplyPort {
  observe(): Promise<NetherSupplyState>
  act(method: string, params: Record<string, unknown>): Promise<any>
  craft(item: string, count: number): Promise<boolean>
  now(): number
  interrupted(): boolean
  log(message: string): void
}
export interface NetherSupplyResult { ready: boolean; interrupted: boolean; reason?: string }

// W14-1b: чёрный список недостижимых кешированных стеблей (wave13-goal слот 3: 20× goto (42,35,-11) «застрял на air»).
// После 2 отказов goto (status=failed/timeout, error, либо <4 бл. сдвига при дистанции >6 бл.) пропускаем точку на 10 мин.
const WOOD_BLACKLIST_TTL_MS = 600000
const failedWoodTargets = new Map<string, { fails: number; until: number }>()
const woodKey = (p: { x: number; y: number; z: number }): string => `${Math.round(p.x)},${Math.round(p.y)},${Math.round(p.z)}`
export function isWoodTargetBlocked(woodAt: { x: number; y: number; z: number } | null | undefined, now: number): boolean {
  if (!woodAt) return false
  const rec = failedWoodTargets.get(woodKey(woodAt))
  if (!rec) return false
  if (now >= rec.until) { failedWoodTargets.delete(woodKey(woodAt)); return false }
  return rec.fails >= 2
}
export function resetFailedWoodTargets(): void {
  failedWoodTargets.clear()
}

const quantity = (state: NetherSupplyState, pattern: RegExp): number => Object.entries(state.inventory)
  .reduce((total, [item, count]) => total + (pattern.test(item) ? count : 0), 0)
const planks = (state: NetherSupplyState): number => quantity(state, /_planks$/)
const wood = (state: NetherSupplyState): number => planks(state) + quantity(state, WOOD_FOR_PLANKS) * 4
const pick = (state: NetherSupplyState): boolean => quantity(state, /^(stone|iron|diamond|netherite)_pickaxe$/) > 0
const diamond = (state: NetherSupplyState): number => quantity(state, /^diamond$/)
const stone = (state: NetherSupplyState): number => quantity(state, /^(cobblestone|cobbled_deepslate|blackstone)$/)

// Дерево в Аду — на палки к новым киркам (доска = 2 палки = кирка) и на стол. С верстаком хватает 4 досок, палки — по ½
// доски: ворота «8 досок» гоняли тело наверх ради двух досок (Full42 ≈35 игр. мин; Full45 06.10 — в 17 бл. от спавнера,
// 558 взмахов, 6 досок и лук из 2 досок). Без верстака — как раньше: 8 дерева, из них 4 доски на стол.
const RESERVE = 4
const woodWithSticks = (state: NetherSupplyState): number => wood(state) + Math.floor(quantity(state, /^stick$/) / 2)
export interface NetherToolsReadyOptions {
  taskDistance?: number
  requiredSwings?: number
}
// Доски и верстак нужны для пополнения, а не для использования уже готовых кирок.
// Когда фактический запас взмахов покрывает задачу (по дистанции цели), будущий крафт не задерживает путь.
export function netherToolsReady(state: NetherSupplyState, opts?: NetherToolsReadyOptions): boolean {
  // Деревянные и золотые кирки открывают штрек к сундуку. Если более прочная кирка уже крафтится на месте, берём её первой.
  if (!pick(state) && (!quantity(state, /^(wooden|golden)_pickaxe$/) || pickCraftable(state))) return false
  if (state.pickSwings >= 260) return true
  if (opts && (opts.requiredSwings != null || opts.taskDistance != null)) {
    // W17B-2: уже у самого бастиона (<= 32 бл.) с железной/алмазной/незеритовой киркой >= 15 взмахов
    // (хватит на 15 золотых блоков = 135 слитков!) — не стопорить добычу из-за отсутствия дерева (w17a-l2-bastion с4).
    const hasHighPick = quantity(state, /^(iron|diamond|netherite)_pickaxe$/) > 0
    if (opts.requiredSwings == null && (opts.taskDistance ?? 999) <= 32 && hasHighPick && state.pickSwings >= 15) return true
    const need = opts.requiredSwings != null
      ? Math.max(20, Math.min(260, Math.round(opts.requiredSwings)))
      : Math.min(260, Math.max(40, Math.round(30 + Math.max(0, opts.taskDistance || 0) * 1.2)))
    if (state.pickSwings >= need && (!pickCraftable(state) || state.pickSwings >= Math.min(260, need + 40))) return true
  }
  return process.env.ND_NE_TOOLS_SOFT === '1' && state.pickSwings >= 100 && !pickCraftable(state)
}
// Сундуки можно осмотреть с любой киркой. Без намеченного золота approachSite начинает обзор в 40 блоках.
export function bastionChestToolsReady(state: NetherSupplyState, distance: number): boolean {
  return Number.isFinite(distance) && !quantity(state, /^(iron|diamond|netherite)_pickaxe$/) &&
    netherToolsReady(state, { taskDistance: Math.max(0, distance - 40) })
}
// Кирка крафтится из принесённого сейчас, без похода за деревом: палки (или дерево на палки), алмаз/железо/камень, верстак (или 4 доски).
export function pickCraftable(state: NetherSupplyState, planksAvailable = wood(state)): boolean {
  const sticks = quantity(state, /^stick$/) >= 2 || planksAvailable >= 2
  const head = diamond(state) >= 3 || quantity(state, /^iron_ingot$/) >= 3 || stone(state) >= 3
  const table = quantity(state, /^crafting_table$/) > 0 || planksAvailable >= 4 + (quantity(state, /^stick$/) >= 2 ? 0 : 2)
  return sticks && head && table
}
// W28 (w27-l3-fullrun slot-1@16m): в Аду уже есть верстак и палки/доски на кирку — осталось только скопать 3 блэкстоуна
// на месте (≈45 с), без слепого поиска стеблей (600 с) и без преждевременного ReturnHomeForSupply в OW!
export function hasWoodForNetherPick(state: NetherSupplyState, planksAvailable = wood(state)): boolean {
  return quantity(state, /^crafting_table$/) > 0 && (quantity(state, /^stick$/) >= 2 || planksAvailable >= 2)
}

export async function replenishNetherTools(port: NetherSupplyPort): Promise<NetherSupplyResult> {
  const deadline = port.now() + 240000
  let state = await port.observe()
  // Крафт кирки из принесённого — при любом хп (физике хп не нужно; ходьба и копка за стеблями/камнем — по-прежнему с хп ≥ 12).
  const hpFree = process.env.ND_GRAPH_HP_PRICE !== '0'
  const safe = (): boolean => !port.interrupted() && port.now() < deadline && state.dimension === 'the_nether' && (hpFree || state.health >= 12)
  const refresh = async (): Promise<void> => { state = await port.observe() }
  const act = async (method: string, params: Record<string, unknown>): Promise<any> => {
    if (safe() && state.health >= 12) {
      const left = (deadline - port.now()) / 1000
      const res = await port.act(method, { ...params, timeoutSeconds: Math.min(Number(params.timeoutSeconds ?? left), left) })
      await refresh()
      return res
    }
    return null
  }
  const craft = async (item: string, count = 1): Promise<boolean> => {
    if (!safe()) return false
    const made = await port.craft(item, count)
    await refresh()
    return made
  }
  const result = (reason?: string): NetherSupplyResult => ({ ready: netherToolsReady(state), interrupted: port.interrupted(), reason })
  if (!safe()) return result('пополнение инструментов сейчас небезопасно')
  if (netherToolsReady(state)) return result()
  port.log(`инструменты Ада: ${state.pickSwings}/260 взмахов, дерево ${woodWithSticks(state)}/${quantity(state, /^crafting_table$/) ? 4 : 8} досок; бюджет 240 с`)
  if (!quantity(state, /^crafting_table$/)) {
    await act('mine', { block: 'crafting_table', count: 1, radius: 3, fair: true, dry: true, timeoutSeconds: 15 })
    if (!safe()) return result('возврат верстака прерван')
  }

  const ensureWood = async (required: number): Promise<boolean> => {
    for (let attempt = 0; attempt < 2 && safe() && wood(state) < required; attempt++) {
      await act('mine', { block: 'crimson_stem,warped_stem', count: Math.ceil((required - wood(state)) / 4), radius: 32, dry: true, timeoutSeconds: 45 })
      if (wood(state) >= required || !safe()) break
      // S1e / W14-1b: стебли из памяти — идём к ним, но после 2 отказов goto (застрял / NO_PATH / <4 бл. сдвига)
      // заносим точку в чёрный список и переключаемся на explore в другую сторону, вместо 20 повторов.
      if (attempt === 0 && state.woodAt) {
        const target = state.woodAt
        const wk = woodKey(target)
        if (isWoodTargetBlocked(target, port.now())) {
          port.log(`стебли (${wk}) в чёрном списке (недостижимы) — ищу дерево в другую сторону`)
          await act('explore', { block: 'crimson_stem,warped_stem', radius: 32, stepDistance: 40, timeoutSeconds: 45, dry: true })
        } else {
          const beforePos = state.pos ? { ...state.pos } : null
          const res = await act('goto', { x: target.x, y: target.y, z: target.z, range: 3, timeoutSeconds: 120 })
          const afterPos = state.pos
          const explicitFail = !!(res && (res.status === 'failed' || res.status === 'timeout' || res.error))
          const noProgress = !!(beforePos && afterPos &&
            Math.hypot(afterPos.x - beforePos.x, afterPos.z - beforePos.z) < 4 &&
            Math.hypot(target.x - afterPos.x, target.z - afterPos.z) > 6)
          if (explicitFail || noProgress) {
            const prev = failedWoodTargets.get(wk)
            const fails = (prev && port.now() < prev.until ? prev.fails : 0) + 1
            failedWoodTargets.set(wk, { fails, until: port.now() + WOOD_BLACKLIST_TTL_MS })
            if (fails >= 2) {
              port.log(`стебли (${wk}) недостижимы (${fails} отказа goto) — добавляю в чёрный список и ищу в другую сторону`)
              if (safe() && wood(state) < required) {
                await act('explore', { block: 'crimson_stem,warped_stem', radius: 32, stepDistance: 40, timeoutSeconds: 45, dry: true })
              }
            }
          } else if (afterPos && Math.hypot(target.x - afterPos.x, target.z - afterPos.z) <= 6) {
            failedWoodTargets.delete(wk)
          }
        }
      } else if (attempt === 0) {
        await act('explore', { block: 'crimson_stem,warped_stem', radius: 32, stepDistance: 40, timeoutSeconds: 45, dry: true })
      }
    }
    for (const [item, count] of Object.entries(state.inventory)) {
      if (WOOD_FOR_PLANKS.test(item) && count > 0 && !(await craft(plankItem(item), count * 4))) break
    }
    return safe() && planks(state) >= required
  }
  const ironAvailable = quantity(state, /^iron_ingot$/) + Math.floor(quantity(state, /^iron_nugget$/) / 9) + 9 * quantity(state, /^iron_block$/)
  const hasCarryHead = diamond(state) >= 3 || ironAvailable >= 3 || stone(state) >= 3
  const woodenPickNeeded = !quantity(state, /_pickaxe$/) && !hasCarryHead
  const tableNeed = quantity(state, /^crafting_table$/) ? 0 : 4
  const stickNeed = quantity(state, /^stick$/) >= 2 ? 0 : 2
  // W28 (w27-l3-fullrun slot-4@63m): при наличии верстака, камня/блэкстоуна/железа и >=2 досок на палки —
  // это уже готовый рецепт 2 каменных кирок (=262 взмаха!) без похода за стеблями и без ReturnHomeForSupply.
  const carriedRecipe = hasCarryHead && wood(state) >= tableNeed + stickNeed
  // Готовый рецепт пополняет кирку сейчас (алмазная 1561 / железная 250 / каменная 131); дерево для следующей замены не задерживает этот крафт.
  const minCraftWood = tableNeed + stickNeed + (woodenPickNeeded ? 3 : 0)
  // W17B-2 + W30 (w29-l25-ne-run slot-1,2): at critical pick depletion (<20 swings or 0 picks) with a crafting_table,
  // spend carried planks for sticks / wooden_pickaxe immediately (no +4 RESERVE gate) instead of failing into ReturnHomeForSupply!
  const emergencyNoPick = !pick(state) || state.pickSwings < 20
  const firstWood = (carriedRecipe || (emergencyNoPick && tableNeed === 0) ? 0 : RESERVE) + minCraftWood
  if (!(await ensureWood(firstWood))) return result(`нет безопасного дерева на ближайший крафт (${firstWood} досок)`)
  if (!quantity(state, /^crafting_table$/) && (!(await craft('crafting_table')) || !quantity(state, /^crafting_table$/))) return result('не удалось восстановить верстак')
  for (let attempt = 0; attempt < 4 && safe() && (!pick(state) || state.pickSwings < 260); attempt++) {
    // При восстановлении стола доски на первую партию палок уже учтены в том же рецепте.
    const sticksBudgeted = attempt === 0 && tableNeed > 0 && carriedRecipe
    const stickWoodNeed = (sticksBudgeted || diamond(state) >= 3 || (quantity(state, /^crafting_table$/) > 0 && hasCarryHead && (!pick(state) || state.pickSwings < 131))) ? 2 : RESERVE + 2
    if (quantity(state, /^stick$/) < 2 && (!(await ensureWood(stickWoodNeed)) || !(await craft('stick', 4)))) break
    if (diamond(state) < 3 && quantity(state, /^iron_ingot$/) < 3 &&
      (!quantity(state, /^(iron|diamond|netherite)_pickaxe$/) || stone(state) < 3)) {
      const missing = 3 - quantity(state, /^iron_ingot$/)
      const nuggetIngots = Math.floor(quantity(state, /^iron_nugget$/) / 9)
      const convert = nuggetIngots >= missing ? missing : quantity(state, /^iron_block$/) > 0 ? 9 : 0
      // Переплавка самородков не вышла (s1-full48 06.10: «серверный рецепт для iron_ingot не совпал» ×4, 0/260 взмахов при
      // 64 cobbled_deepslate — 20+ мин «пауза») — каменная кирка из того, что есть, а не конец пополнения.
      if (convert && (!(await craft('iron_ingot', convert)) || quantity(state, /^iron_ingot$/) < 3) && stone(state) < 3) break
    }
    if (diamond(state) >= 3) {
      if (!(await craft('diamond_pickaxe'))) break
    } else if (!quantity(state, /^(iron|diamond|netherite)_pickaxe$/) && quantity(state, /^iron_ingot$/) >= 3) {
      if (!(await craft('iron_pickaxe'))) break
    } else if (stone(state) >= 3) {
      if (!(await craft('stone_pickaxe'))) break
    } else if (quantity(state, /^iron_ingot$/) >= 3) {
      if (!(await craft('iron_pickaxe'))) break
    } else {
      // W28 (w27-l25-ne-run s1@18m & w27-l3 s3@65m): если кирка на последнем издыхании (<12 взмахов) или сломалась
      // прямо на первом ударе по блэкстоуну — скрафтить wooden_pickaxe и докопать этот же блэкстоун, а не идти в explore с пустыми руками!
      const ensureMiningPick = async (): Promise<boolean> => {
        if (quantity(state, /_pickaxe$/) > 0 && state.pickSwings >= 12) return true
        const stickNeedNow = quantity(state, /^stick$/) >= 2 ? 0 : 2
        const woodNeedNow = (quantity(state, /^crafting_table$/) > 0 ? 0 : 4) + stickNeedNow + 3
        if (!(await ensureWood(woodNeedNow))) return false
        if (quantity(state, /^stick$/) < 2 && !(await craft('stick', 4))) return false
        return await craft('wooden_pickaxe')
      }
      if (!(await ensureMiningPick())) break
      const previous = stone(state)
      const material = 'blackstone,cobblestone,cobbled_deepslate,stone,deepslate'
      await act('mine', { block: material, count: 6, radius: 24, fair: true, dry: true, timeoutSeconds: 35 })
      if (stone(state) <= previous && safe() && !quantity(state, /_pickaxe$/)) {
        if (await ensureMiningPick()) {
          await act('mine', { block: material, count: 6, radius: 24, fair: true, dry: true, timeoutSeconds: 35 })
        }
      }
      if (stone(state) <= previous && safe()) {
        port.log('материал кирки не виден или недоступен отсюда — поиск новым взглядом, до 45 с внутри бюджета 240 с')
        // W126/s23: глухой штрек стоит два взмаха на метр, ещё три нужны на сам чернит.
        const stepDistance = 40
        await act('explore', { block: material, radius: 24, stepDistance, fair: true, dry: true, newView: true,
          openView: state.pickSwings < 2 * stepDistance + 3, timeoutSeconds: 45 })
        if (safe() && !quantity(state, /_pickaxe$/)) await ensureMiningPick()
        await act('mine', { block: material, count: 6, radius: 24, fair: true, dry: true, timeoutSeconds: 35 })
      }
      if (stone(state) <= previous) break
    }
  }
  if (netherToolsReady(state)) return result()
  return result(safe() ? 'инструменты не пополнены: безопасного дерева или материала кирки нет' : 'пополнение прервано или исчерпало бюджет')
}

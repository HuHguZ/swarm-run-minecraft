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

// W169 (w168-l3 s3@101..150м): если открытый explore(чернит) в этом секторе уже срывался по TACTICAL,
// а в рюкзаке есть верстак и запас досок — не крутим бесконечные срывы explore, а сразу докрафчиваем
// деревянные кирки до >=260 взмахов (незерак/кирпич/чернит/золотая руда ломаются деревянной киркой в 1.21.11).
const MATERIAL_TAC_TTL_MS = 5 * 60000
const failedMaterialExplores = new Map<string, { fails: number; until: number }>()
const materialTacKey = (p: { x: number; y: number; z: number } | null | undefined): string | null =>
  p ? `${Math.floor(p.x / 24)},${Math.floor(p.z / 24)}` : null
export function resetFailedMaterialExplores(): void {
  failedMaterialExplores.clear()
}

const quantity = (state: NetherSupplyState, pattern: RegExp): number => Object.entries(state.inventory)
  .reduce((total, [item, count]) => total + (pattern.test(item) ? count : 0), 0)
const planks = (state: NetherSupplyState): number => quantity(state, /_planks$/)
const wood = (state: NetherSupplyState): number => planks(state) + quantity(state, WOOD_FOR_PLANKS) * 4
// W196 (w195-l3 s4@146..150м: 3 jungle_planks + 1 oak_planks зацикливали craft('crafting_table')):
// prismarine-recipe требует 4 доски ОДНОЙ породы на верстак и 2 доски ОДНОЙ породы на палки.
export function planksBySpecies(inventory: Record<string, number>): Record<string, number> {
  const bySpecies: Record<string, number> = {}
  for (const [item, count] of Object.entries(inventory || {})) {
    if (!count || count <= 0) continue
    if (/_planks$/.test(item)) {
      bySpecies[item] = (bySpecies[item] || 0) + count
    } else if (WOOD_FOR_PLANKS.test(item)) {
      const p = plankItem(item)
      bySpecies[p] = (bySpecies[p] || 0) + count * 4
    }
  }
  return bySpecies
}
export function maxSingleSpeciesPlanks(inventory: Record<string, number>): number {
  let best = 0
  for (const n of Object.values(planksBySpecies(inventory))) if (n > best) best = n
  return best
}
// Запасные палки стоит делать из досок сверх цены замены верстака.
// Саму кирку всё равно куём из последней пары досок при доступном столе.
export function spareStickTarget(inventory: Record<string, number>, want: number): number {
  const sticks = inventory.stick || 0
  const surplus = Math.max(0, maxSingleSpeciesPlanks(inventory) - 4)
  return Math.min(want, sticks + 4 * Math.floor(surplus / 2))
}
export function canCraftTableFromWood(inventory: Record<string, number>, sticksNeeded = 0): boolean {
  if ((inventory?.crafting_table || 0) > 0) return true
  const bySpecies = planksBySpecies(inventory)
  const entries = Object.entries(bySpecies)
  if (!entries.some(([, n]) => n >= 4)) return false
  if (sticksNeeded <= 0) return true
  for (const [sp, n] of entries) {
    if (n < 4) continue
    if (n - 4 >= 2) return true
    for (const [sp2, n2] of entries) {
      if (sp2 !== sp && n2 >= 2) return true
    }
  }
  return false
}
const pick = (state: NetherSupplyState): boolean => quantity(state, /^(stone|iron|diamond|netherite)_pickaxe$/) > 0
const diamond = (state: NetherSupplyState): number => quantity(state, /^diamond$/)
const stone = (state: NetherSupplyState): number => quantity(state, /^(cobblestone|cobbled_deepslate|blackstone)$/)

// Считаем только то, что можно превратить в головку кирки без печи или похода.
// Самородки собираются девятками, блок распаковывается целиком. После крафта
// заново читаем рюкзак — доступный рецепт не означает, что слитки уже получены.
export function pickMaterials(inventory: Record<string, number>) {
  const ingots = inventory.iron_ingot || 0
  const fromNuggets = Math.floor((inventory.iron_nugget || 0) / 9)
  const fromBlocks = (inventory.iron_block || 0) * 9
  const missing = Math.max(0, 3 - ingots)
  const iron = ingots + fromNuggets + fromBlocks
  const rock = (inventory.cobblestone || 0) + (inventory.cobbled_deepslate || 0) + (inventory.blackstone || 0)
  return {
    iron,
    convert: fromNuggets >= missing ? missing : fromBlocks ? 9 : 0,
    stone: rock,
    head: (inventory.diamond || 0) >= 3 || iron >= 3 || rock >= 3
  }
}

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
// Кирка крафтится из принесённого сейчас, без похода за деревом: палки (или дерево на палки), алмаз/железо/камень, верстак (или 4 доски одной породы).
export function pickCraftable(state: NetherSupplyState, planksAvailable = wood(state)): boolean {
  const customPlanks = planksAvailable !== wood(state)
  const needSticks = quantity(state, /^stick$/) < 2
  const sticks = !needSticks || (customPlanks ? planksAvailable >= 2 : maxSingleSpeciesPlanks(state.inventory) >= 2)
  const { head } = pickMaterials(state.inventory)
  const table = quantity(state, /^crafting_table$/) > 0 || (
    customPlanks
      ? planksAvailable >= 4 + (needSticks ? 2 : 0)
      : canCraftTableFromWood(state.inventory, needSticks ? 2 : 0)
  )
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
    // W194: радиус 12 вместо 3 — подбираем верстак, оставленный в 4–10 бл. при предыдущем крафте под угрозой.
    await act('mine', { block: 'crafting_table', count: 1, radius: 12, fair: true, dry: true, timeoutSeconds: 15 })
    if (!safe()) return result('возврат верстака прерван')
  }

  const ensureWood = async (required: number, opts?: { needTable?: boolean; needSticks?: boolean }): Promise<boolean> => {
    const needTable = !!opts?.needTable && !quantity(state, /^crafting_table$/)
    const needSticks = !!opts?.needSticks && quantity(state, /^stick$/) < 2
    const speciesOk = (): boolean =>
      (!needTable || maxSingleSpeciesPlanks(state.inventory) >= 4) &&
      (!needSticks || maxSingleSpeciesPlanks(state.inventory) >= 2)
    const woodEnough = (): boolean => wood(state) >= required && speciesOk()
    const planksEnough = (): boolean => planks(state) >= required && speciesOk()
    let stemUnsafe = false
    // W201 (w200-l25 s1@23..75м, s4@34..75м: 0 кирок с iron_ingot×7 / cobblestone×45 → 52 мин в ReturnHomeForSupply):
    // при 0 кирок и готовой головке (железо/камень/алмаз >= 3) активно ищем и рубим 1–2 стебля РУКОЙ (до 3 попыток с расширением шага)!
    const zeroPickCarryHead = !quantity(state, /_pickaxe$/) && pickMaterials(state.inventory).head
    for (let attempt = 0; attempt < 2 && safe() && !woodEnough(); attempt++) {
      const missingWood = Math.max(required - wood(state), !speciesOk() ? 4 : 0)
      const res = await act('mine', { block: 'crimson_stem,warped_stem', count: Math.max(1, Math.ceil(missingWood / 4)), radius: zeroPickCarryHead ? 48 : 32, dry: true, timeoutSeconds: 45 })
      // W141 fix 7: рубка стеблей небезопасна (нет зол. брони / враги / лава / хп <12) — replenish выходит честно
      // из поиска дерева (пополнение из принесённого), а не жжёт бюджет 240 с на goto/explore к недостижимым стеблям.
      if (res && (res.code === 'UNSAFE' || /небезопасн/.test(String(res.error || '')))) { stemUnsafe = true; break }
      if (woodEnough() || !safe()) break
      // S1e / W14-1b / W199 (w198-l3 s1@116.2м: AcquireNetherTools с y=40 упал в лавовое море y=29):
      // не спускаемся к точкам у уровня лавового моря (y<=34 или ниже текущего низкого берега y<=42) и всегда ставим maxFallHp:0!
      const atLavaSeaLevel = !!(state.pos && state.pos.y <= 34)
      if (attempt === 0 && !atLavaSeaLevel && state.woodAt) {
        const target = state.woodAt
        const wk = woodKey(target)
        const targetLowLava = target.y <= 34
        if (targetLowLava) {
          port.log(`стебли (${wk}) у уровня лавового моря (y=${Math.round(target.y)}) — пропускаю goto, ищу безопасно в сторону`)
          await act('explore', { block: 'crimson_stem,warped_stem', radius: 32, stepDistance: 40, timeoutSeconds: 45, dry: true, maxFallHp: 0 })
        } else if (isWoodTargetBlocked(target, port.now())) {
          port.log(`стебли (${wk}) в чёрном списке (недостижимы) — ищу дерево в другую сторону`)
          await act('explore', { block: 'crimson_stem,warped_stem', radius: 32, stepDistance: 40, timeoutSeconds: 45, dry: true, maxFallHp: 0 })
        } else {
          const beforePos = state.pos ? { ...state.pos } : null
          const recordWoodFail = (tacAbort = false): number => {
            const prev = failedWoodTargets.get(wk)
            const fails = (prev && port.now() < prev.until ? prev.fails : 0) + (tacAbort ? 1 : 1)
            failedWoodTargets.set(wk, { fails, until: port.now() + WOOD_BLACKLIST_TTL_MS })
            return fails
          }
          // W202 (w201-l25 s1@14..15м: 6× подряд goto(-117,78,23) → TACTICAL без занесения в failedWoodTargets → 38 мин ReturnHomeForSupply!):
          // фиксируем отказ woodAt даже если act('goto') бросает исключение (STRATEGY_INTERRUPTED) или возвращает status='interrupted'/code='TACTICAL'!
          let res: any
          try {
            res = await act('goto', { x: target.x, y: target.y, z: target.z, range: 3, timeoutSeconds: 120, maxFallHp: 0 })
          } catch (err) {
            recordWoodFail(true)
            throw err
          }
          const afterPos = state.pos
          const explicitFail = !!(res && (res.status === 'failed' || res.status === 'timeout' || res.status === 'interrupted' || res.code === 'TACTICAL' || res.error)) || port.interrupted()
          const noProgress = !!(beforePos && afterPos &&
            Math.hypot(afterPos.x - beforePos.x, afterPos.z - beforePos.z) < 4 &&
            Math.hypot(target.x - afterPos.x, target.z - afterPos.z) > 6)
          if (explicitFail || noProgress) {
            const fails = recordWoodFail(port.interrupted() || res?.code === 'TACTICAL')
            if (fails >= 2) {
              port.log(`стебли (${wk}) недостижимы (${fails} отказа goto) — добавляю в чёрный список и ищу в другую сторону`)
              if (safe() && !woodEnough()) {
                await act('explore', { block: 'crimson_stem,warped_stem', radius: 32, stepDistance: 40, timeoutSeconds: 45, dry: true, maxFallHp: 0 })
              }
            } else if (safe() && !woodEnough()) {
              // W194 (w193-l3 s2@117м): при 1-м отказе goto к запомненному стеблю сразу делаем короткий обзор 16 бл., чтобы найти досягаемый стебель рядом!
              await act('explore', { block: 'crimson_stem,warped_stem', radius: 48, stepDistance: 16, newView: true, timeoutSeconds: 40, dry: true, maxFallHp: 0 })
            }
          } else if (afterPos && Math.hypot(target.x - afterPos.x, target.z - afterPos.z) <= 6) {
            failedWoodTargets.delete(wk)
          }
        }
      } else if (attempt === 0 && !atLavaSeaLevel) {
        const beforeExpPos = state.pos ? { ...state.pos } : null
        const ex = await act('explore', { block: 'crimson_stem,warped_stem', radius: zeroPickCarryHead ? 48 : 32, stepDistance: 40, timeoutSeconds: 45, dry: true, maxFallHp: 0 })
        // W194 + W201: если explore stepDistance:40 не нашёл дерево — при «пути нет» пробуем 16 бл., а при 0 кирок с головкой делаем дополнительный обзор 24 бл.!
        const movedExp = beforeExpPos && state.pos ? Math.hypot(state.pos.x - beforeExpPos.x, state.pos.z - beforeExpPos.z) : 0
        if (safe() && !woodEnough() && movedExp < 4 && /пути нет|No path/i.test(String(ex?.detail?.note || ex?.error || ''))) {
          await act('explore', { block: 'crimson_stem,warped_stem', radius: 48, stepDistance: 16, newView: true, timeoutSeconds: 40, dry: true, maxFallHp: 0 })
        } else if (safe() && !woodEnough() && zeroPickCarryHead) {
          await act('explore', { block: 'crimson_stem,warped_stem', radius: 48, stepDistance: 24, newView: true, timeoutSeconds: 40, dry: true, maxFallHp: 0 })
        }
      }
    }
    for (const [item, count] of Object.entries(state.inventory)) {
      if (WOOD_FOR_PLANKS.test(item) && count > 0 && !(await craft(plankItem(item), count * 4))) break
    }
    if (safe() && planksEnough()) return true
    // W141 fix 7: безопасного дерева нет — выход с честной причиной (запас досок принесён в Аду через kit fix 6).
    // W150 P4: вместо бесконечного «откладываю» — фолбэк ниже (копка головки из blackstone/stone + принесённые
    // палки/доски → крафт каменной кирки), а не тихое ожидание TreeSearch.
    if (stemUnsafe) { port.log('дерева в Аду нет безопасно — фолбэк: копка головки из blackstone/stone + принесённые палки/доски (на кирку нужно ≥4 досок)'); return false }
    return safe() && planksEnough()
  }
  // W150 P4: фолбэк головки кирки из blackstone/stone — в Аду есть (jar 1.21.11: ore_blackstone в nether_wastes
  // + blackstone_blobs; #stone_tool_materials = cobblestone/blackstone/cobbled_deepslate, plain stone/deepslate — нет).
  // Копка требует кирку (≥3 взмахов на 3 блока головка); палки — только из дерева (принесённые/stebla). Это замена
  // бесконечного «откладываю до пополнения»: головку копаем locally, а дерево ищем безопасно (ensureWood explore).
  const minePickHead = async (): Promise<boolean> => {
    if (!safe() || !pick(state) || state.pickSwings < 3) return false
    const need = 3 - stone(state)
    if (need <= 0) return true
    const res = await act('mine', { block: 'blackstone,cobblestone,cobbled_deepslate', count: need, radius: 24, fair: true, dry: true, timeoutSeconds: 40 }).catch(() => null)
    await refresh()
    return stone(state) >= 3
  }
  const { iron: ironAvailable, head: hasCarryHead } = pickMaterials(state.inventory)
  const woodenPickNeeded = !quantity(state, /_pickaxe$/) && !hasCarryHead
  const tableNeed = quantity(state, /^crafting_table$/) ? 0 : 4
  const stickNeed = quantity(state, /^stick$/) >= 2 ? 0 : 2
  // W28 + W196: при наличии верстака (или 4 досок одной породы на верстак), камня/блэкстоуна/железа и >=2 досок на палки —
  // это уже готовый рецепт 2 каменных кирок (=262 взмаха!) без похода за стеблями и без ReturnHomeForSupply.
  const carriedRecipe = pickCraftable(state)
  // Готовый рецепт пополняет кирку сейчас (алмазная 1561 / железная 250 / каменная 131); дерево для следующей замены не задерживает этот крафт.
  const minCraftWood = tableNeed + stickNeed + (woodenPickNeeded ? 3 : 0)
  // W17B-2 + W30 + W201: at critical pick depletion (<20 swings or 0 picks) with a crafting_table OR carried pickaxe head (iron/stone>=3),
  // spend 2 stems (8 planks = table + 4 sticks = 2 full pickaxes!) immediately without +4 RESERVE gate!
  const emergencyNoPick = !pick(state) || state.pickSwings < 20
  const firstWood = (carriedRecipe || (emergencyNoPick && (tableNeed === 0 || hasCarryHead)) ? 0 : RESERVE) + minCraftWood
  // Если железная кирка уже есть, одной каменной на оставшийся путь часто
  // достаточно. Если на те же две палки железная заменит две каменных, это
  // экономит и ручку, и ещё одну установку верстака.
  let conversionFailed = false
  const craftHead = async (target: number): Promise<boolean> => {
    if (diamond(state) >= 3) return craft('diamond_pickaxe')
    const stock = pickMaterials(state.inventory)
    const high = quantity(state, /^(iron|diamond|netherite)_pickaxe$/) > 0
    const savedSwings = Math.min(250, target - state.pickSwings) - 131
    if (stock.iron >= 3 && (!high || stock.stone < 3 || savedSwings > 0)) {
      if (stock.convert && !conversionFailed) {
        conversionFailed = !(await craft('iron_ingot', stock.convert)) || quantity(state, /^iron_ingot$/) < 3
      }
      if (quantity(state, /^iron_ingot$/) >= 3) return craft('iron_pickaxe')
    }
    return stone(state) >= 3 && craft('stone_pickaxe')
  }
  if (!(await ensureWood(firstWood, { needTable: tableNeed > 0 }))) {
    // W150 P4: безопасного дерева нет — фолбэк вместо бесконечного «откладываю до пополнения». Головку кирки
    // копаем из blackstone/stone (в Аду есть; #stone_tool_materials), палки/доски — принесённые; безопасный
    // поиск дерева уже в ensureWood (explore + goto + чёрный список небезопасных стеблей). Иначе честный
    // не-готов — вызывающий (nether.ts:611) решает возврат домой, а не тихое ожидание TreeSearch.
    if (await minePickHead()) await refresh()
    // W207 (w206-l3 s4@79..101м: oak_planks×3 + stick×1 + crafting_table×1): до крафта кирки сначала докрафчиваем
    // верстак/палки из принесённых досок, иначе craft('stone_pickaxe') падает при stick=1!
    if (pickCraftable(state)) {
      if (!quantity(state, /^crafting_table$/) && canCraftTableFromWood(state.inventory, quantity(state, /^stick$/) < 2 ? 2 : 0)) {
        await craft('crafting_table')
      }
      if (quantity(state, /^stick$/) < 2 && maxSingleSpeciesPlanks(state.inventory) >= 2) {
        await craft('stick', 4)
      }
      if (await craftHead(260) && netherToolsReady(state)) return result()
    }
    return result(`инструменты не пополнены: безопасного дерева нет (досок ${planks(state)}, палок ${quantity(state, /^stick$/)}/2, stone ${stone(state)}/3) — копка головки не дала кирки; возврат домой или безопасный поиск дерева`)
  }
  if (!quantity(state, /^crafting_table$/) && (!(await craft('crafting_table')) || !quantity(state, /^crafting_table$/))) return result('не удалось восстановить верстак')
  // W172 (w171-l3 s2/s3/s4): при истощении кирок (<100 взмахов) и крупном носимом запасе камня (>=24) + верстаке +
  // запасе дерева из OW (>=12 досок-экв.) сразу докрафчиваем 3–4 каменные кирки (>=390 взмахов) прямо на месте без explore/ReturnHome!
  const bulkCarryRefill = stone(state) >= 24 && wood(state) >= 12 && quantity(state, /^crafting_table$/) > 0 &&
    state.pickSwings < 100 && (ironAvailable < 3 || quantity(state, /^(iron|diamond|netherite)_pickaxe$/) > 0)
  const targetSwings = () => (bulkCarryRefill && stone(state) >= 3 && (quantity(state, /^stick$/) >= 2 || wood(state) >= RESERVE + 2)) ? 390 : 260
  for (let attempt = 0; attempt < 5 && safe() && (!pick(state) || state.pickSwings < targetSwings()); attempt++) {
    // Резерв — цена будущей замены стола. Не ищем его до готового рецепта:
    // последняя пара досок при уже имеющемся столе даёт две рабочие ручки.
    const head = pickMaterials(state.inventory).head
    const stickWoodNeed = head || emergencyNoPick ? 2 : RESERVE + 2
    if (quantity(state, /^stick$/) < 2 && (!(await ensureWood(stickWoodNeed, { needSticks: true })) || !(await craft('stick', 4)))) break
    if (head) {
      if (!(await craftHead(targetSwings()))) break
    } else {
      // W28 (w27-l25-ne-run s1@18m & w27-l3 s3@65m): если кирка на последнем издыхании (<12 взмахов) или сломалась
      // прямо на первом ударе по блэкстоуну — скрафтить wooden_pickaxe и докопать этот же блэкстоун, а не идти в explore с пустыми руками!
      const ensureMiningPick = async (): Promise<boolean> => {
        if (quantity(state, /_pickaxe$/) > 0 && state.pickSwings >= 12) return true
        const stickNeedNow = quantity(state, /^stick$/) >= 2 ? 0 : 2
        const woodNeedNow = (quantity(state, /^crafting_table$/) > 0 ? 0 : 4) + stickNeedNow + 3
        if (!(await ensureWood(woodNeedNow, { needTable: !quantity(state, /^crafting_table$/), needSticks: stickNeedNow > 0 }))) return false
        if (quantity(state, /^stick$/) < 2 && !(await craft('stick', 4))) return false
        return await craft('wooden_pickaxe')
      }
      if (!(await ensureMiningPick())) break
      const previous = stone(state)
      const material = 'blackstone,cobblestone,cobbled_deepslate,stone,deepslate'
      const materialRadius = stone(state) < 3 ? 36 : 24
      await act('mine', { block: material, count: 6, radius: materialRadius, fair: true, dry: true, timeoutSeconds: 35 })
      if (stone(state) <= previous && safe() && !quantity(state, /_pickaxe$/)) {
        if (await ensureMiningPick()) {
          await act('mine', { block: material, count: 6, radius: materialRadius, fair: true, dry: true, timeoutSeconds: 35 })
        }
      }
      const mk = materialTacKey(state.pos)
      if (stone(state) > previous && mk) failedMaterialExplores.delete(mk)
      if (stone(state) <= previous && safe()) {
        const tacRec = mk ? failedMaterialExplores.get(mk) : undefined
        const recentTac = !!(tacRec && port.now() < tacRec.until && tacRec.fails >= 1)
        if (tacRec && port.now() >= tacRec.until && mk) failedMaterialExplores.delete(mk)
        const needStickPlanksNow = quantity(state, /^stick$/) >= 2 ? 0 : 2
        // W202 (w201-l25 s1@12..14м): при повторном тактическом срыве explore(чернит) и критичном остатке (<100 взмахов)
        // не держим +RESERVE(4) и сразу докрафчиваем деревянные кирки из имеющихся досок, вместо нового срыва в explore!
        const tacWoodReserve = state.pickSwings < 100 ? 0 : RESERVE
        const canWoodFallback = quantity(state, /^crafting_table$/) > 0 && planks(state) >= tacWoodReserve + 3 + needStickPlanksNow
        if (recentTac && canWoodFallback) {
          port.log('открытый поиск чернита рядом уже срывался боем — сразу докрафчиваю деревянные кирки из запаса досок')
        } else {
          port.log('материал кирки не виден или недоступен отсюда — поиск новым взглядом, до 45 с внутри бюджета 240 с')
          // W126/s23: глухой штрек стоит два взмаха на метр, ещё три нужны на сам чернит.
          const stepDistance = 40
          let exRes: any
          try {
            exRes = await act('explore', { block: material, radius: 24, stepDistance, fair: true, dry: true, newView: true,
              openView: state.pickSwings < 2 * stepDistance + 3, maxFallHp: 0, timeoutSeconds: 45 })
          } catch (err) {
            if (mk && stone(state) <= previous) {
              failedMaterialExplores.set(mk, { fails: (tacRec?.fails || 0) + 1, until: port.now() + MATERIAL_TAC_TTL_MS })
            }
            throw err
          }
          const exNoPath = exRes?.detail?.stuck || exRes?.stuck || /пути нет ни в одну из 8 сторон/.test(String(exRes?.detail?.note || exRes?.note || exRes?.error || ''))
          if ((port.interrupted() || exRes?.status === 'interrupted' || exRes?.code === 'TACTICAL' || exNoPath) && mk && stone(state) <= previous) {
            failedMaterialExplores.set(mk, { fails: (tacRec?.fails || 0) + 1, until: port.now() + MATERIAL_TAC_TTL_MS })
          }
          if (safe() && !quantity(state, /_pickaxe$/)) await ensureMiningPick()
          if (safe()) await act('mine', { block: material, count: 6, radius: materialRadius, fair: true, dry: true, timeoutSeconds: 35 })
          if (stone(state) > previous && mk) failedMaterialExplores.delete(mk)
        }
      }
      if (stone(state) <= previous) {
        // W160 + W170 (w159-l3 s3@60м & w169-l3 s1@41..48м: 0 расходных кирок с iron_pickaxe(23), oak_planks×5 + stick×5,
        // чернита рядом нет → RESERVE=4 блокировал крафт деревянной кирки и давал 6× BASTION_SEARCH_SUPPLY!):
        // если чернита не нашлось и в рюкзаке есть верстак+доски — докрафчиваем деревянные кирки до >=260 взмахов
        // (при 0 расходных wooden/stone кирок снимаем резерв 4 на первую расходную кирку, чтобы не тратить железную).
        let woodCrafted = 0
        while (safe() && woodCrafted < 4 && state.pickSwings < 260 && quantity(state, /^crafting_table$/) > 0) {
          const needStickPlanks = quantity(state, /^stick$/) >= 2 ? 0 : 2
          const noExpendablePick = quantity(state, /^(wooden|stone)_pickaxe$/) === 0
          const reserveNow = (noExpendablePick || state.pickSwings < 100) ? 0 : RESERVE
          if (planks(state) < reserveNow + 3 + needStickPlanks) break
          if (quantity(state, /^stick$/) < 2 && !(await craft('stick', 4))) break
          if (!(await craft('wooden_pickaxe'))) break
          woodCrafted++
        }
        break
      }
    }
  }
  if (netherToolsReady(state)) return result()
  return result(safe() ? 'инструменты не пополнены: безопасного дерева или материала кирки нет' : 'пополнение прервано или исчерпало бюджет')
}

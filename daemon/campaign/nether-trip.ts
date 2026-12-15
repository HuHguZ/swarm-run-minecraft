'use strict'
// Поход в Ад: вход, прибытие, золото, отказ и смена причины, пополнение запаса.
import { only } from './flags'
import { strategyInterrupted, state, sit, died, known, fightGearWanted, netherSearchFailure, homeForGearState,
  setHomeForGearState, ironChestTried } from './state'
import { log } from './log'
import { have, dim, FOOD, RAW, LOGS, planksFor, goldOn, shieldOn, lighter, fireResReady } from './queries'
import { sense, refresh, readMemory } from './observe'
import { READY, fightReady, owFastTrack, foodReturnOffer, stageRun, netherFoodNeed } from './stages/table'
import { noteNetherRecovery, rodsWanted, netherRetryState, netherFailureState, netherSupply, netherSupplyState } from './nether-plan'
import { act } from './act'
import { goToward, returnFromNether, walkAway } from './travel'
import { eatTo, craft, sticks, smeltAll } from './kit'
import { cook } from './food'
import { routeFood, routeHunt } from './route-wiring'
import { intelligence } from './strategy-bridge'
import { canCraftTableFromWood, maxSingleSpeciesPlanks, pickMaterials, spareStickTarget } from '../src/campaign/nether-supply'
import * as gameClock from '../src/game-clock'
// W25 (w24-l3-fullrun slot-4@136.3m): огнестойкие мягкие блоки → огнестойкий камень (при кирке >=15) →
// горючие доски Верхнего мира только в крайнем случае, чтобы не запечатывать себя горючим дубом у лавы/огня портала.
const HAND_SOFT_SEAL_BLOCKS = [
  'dirt', 'coarse_dirt', 'soul_soil', 'soul_sand',
  'crimson_planks', 'warped_planks'
]
const FIREPROOF_SOFT_SEAL_BLOCKS = ['netherrack', ...HAND_SOFT_SEAL_BLOCKS]
const FLAMMABLE_SEAL_BLOCKS = [
  'oak_planks', 'spruce_planks', 'birch_planks', 'jungle_planks',
  'acacia_planks', 'dark_oak_planks'
]
const SOFT_SEAL_BLOCKS = [...FIREPROOF_SOFT_SEAL_BLOCKS, ...FLAMMABLE_SEAL_BLOCKS]
const PICK_SEAL_BLOCKS = ['cobblestone', 'stone', 'andesite', 'diorite', 'granite', 'tuff']
const HARD_SEAL_BLOCKS_RE = /^(cobbled_deepslate|deepslate|obsidian|crying_obsidian|blackstone|polished_blackstone|polished_blackstone_bricks|cracked_polished_blackstone_bricks|basalt|polished_basalt|nether_bricks|cracked_nether_bricks|red_nether_bricks|end_stone)$/

function hasActiveNetherThreat (s: any = state, si: any = sit): boolean {
  return (si?.foes ?? 0) > 0 || (s?.tactics?.threatLevel ?? 0) >= 2 || ((si?.fight?.order?.length ?? 0) > 0)
}
// W138/10: arrival threat classification — the bot ran straight under 6 skeleton arrows (shield didn't save the
// volley). Melee group <=16, skeleton arrows <=24 (arrow range), unarmored piglin pack <=24, ghast <=40.
function arrivalThreat (name: string, dist: number, opts: { goldOn?: boolean } = {}): boolean {
  const n = String(name || '').toLowerCase().replace(/ /g, '_')
  if (/^(hoglin|piglin_brute|magma_cube|wither_skeleton|blaze)$/.test(n)) return dist <= 16
  if (n === 'skeleton') return dist <= 24
  if (n === 'piglin') return !opts.goldOn && dist <= 24
  if (n === 'ghast') return dist <= 40
  return false
}

function chooseBurrowSealBlock (inventory: Record<string, number> = state.inventory || {}, pickSwings?: number): string | null {
  const sw = pickSwings ?? (netherSupplyState().pickSwings || 0)
  // W30 (w29-l25-ne-run slot-4): without a pickaxe (sw < 15), prefer genuinely hand-breakable blocks
  // (dirt/soul_soil/soul_sand/planks) BEFORE netherrack (which requires a pickaxe to break out cleanly).
  if (sw < 15) {
    for (const name of HAND_SOFT_SEAL_BLOCKS) {
      if ((inventory[name] || 0) > 0) return name
    }
    for (const name of FLAMMABLE_SEAL_BLOCKS) {
      if ((inventory[name] || 0) > 0) return name
    }
    if ((inventory.netherrack || 0) > 0) return 'netherrack'
    return null
  }
  for (const name of FIREPROOF_SOFT_SEAL_BLOCKS) {
    if ((inventory[name] || 0) > 0) return name
  }
  for (const name of PICK_SEAL_BLOCKS) {
    if ((inventory[name] || 0) > 0) return name
  }
  for (const name of FLAMMABLE_SEAL_BLOCKS) {
    if ((inventory[name] || 0) > 0) return name
  }
  return null
}

function shouldBurrowInNether (opts: {
  why?: string
  requireThreat?: boolean
  inventory?: Record<string, number>
  pickSwings?: number
  threat?: boolean
  onFire?: boolean
} = {}): { allow: boolean; reason: 'ok' | 'no-threat' | 'no-soft-seal-block' | 'in-lava' | 'in-fire'; sealBlock: string | null } {
  if (sit.inLava || (typeof state !== 'undefined' && !!(state as any)?.inLava)) return { allow: false, reason: 'in-lava', sealBlock: null }
  if (opts.onFire ?? (sit.onFire || (typeof state !== 'undefined' && !!(state as any)?.onFire))) return { allow: false, reason: 'in-fire', sealBlock: null }
  const requireThreat = opts.requireThreat !== false
  const threat = opts.threat ?? hasActiveNetherThreat()
  if (requireThreat && !threat) return { allow: false, reason: 'no-threat', sealBlock: null }
  const inv = opts.inventory ?? (state.inventory || {})
  const sw = opts.pickSwings ?? (netherSupplyState().pickSwings || 0)
  const sealBlock = chooseBurrowSealBlock(inv, sw)
  // W30 (w29-l25-ne-run slot-4): on failed return home ('домой не вышло') with 0 pickaxes and ONLY netherrack,
  // never self-entomb inside a netherrack box that blocks explore/goto for 19 minutes!
  if (sw < 15 && sealBlock === 'netherrack' && /домой не вышло/.test(String(opts.why || ''))) {
    return { allow: false, reason: 'no-soft-seal-block', sealBlock: null }
  }
  // Without a usable pickaxe (or low durability), never plug yourself in with hard stone (cobbled_deepslate/obsidian/blackstone).
  if (!sealBlock && sw < 15) {
    const hasOnlyHardOrNone = Object.entries(inv).every(([k, v]) => !v || HARD_SEAL_BLOCKS_RE.test(k) || !SOFT_SEAL_BLOCKS.includes(k))
    if (hasOnlyHardOrNone) return { allow: false, reason: 'no-soft-seal-block', sealBlock: null }
  }
  return { allow: true, reason: 'ok', sealBlock }
}

let lastIronPickRecoveryKey = ''
let lastIronPickRecoveryAt = -Infinity
async function tryNetherPickRecovery (opts: { wantIron?: boolean } = {}): Promise<{ recovered: boolean; crafted?: string; tried: boolean }> {
  const PICK = opts.wantIron ? /^(iron|diamond|netherite)_pickaxe$/ : /^(stone|iron|diamond|netherite)_pickaxe$/
  if (dim() !== 'the_nether' || died || have(PICK) > 0) return { recovered: have(PICK) > 0, tried: false }
  const hasDiamond = have('diamond') >= 3
  const materials = pickMaterials(state.inventory || {})
  const hasIron = materials.iron >= 3
  const hasStone = !opts.wantIron && materials.stone >= 3
  if (!hasDiamond && !hasIron && !hasStone) return { recovered: false, tried: false }
  const totalPlanks = () => have(/_planks$/) + 4 * have(/_(log|stem|wood|hyphae)$/)
  const minPlanksNeeded = () => (have('crafting_table') < 1 ? 4 : 0) + (have('stick') < 2 ? 2 : 0)
  // W196 (w195-l3 s4@146..150м: jungle_planks×3 + oak_planks×1 зацикливали craft('crafting_table')):
  // проверяем 4 доски ОДНОЙ породы на верстак и 2 одной породы на палки до вызова craftNow()!
  const canMakeTableNow = () => have('crafting_table') >= 1 || canCraftTableFromWood(state.inventory || {}, have('stick') < 2 ? 2 : 0)
  const hasWoodNow = () => totalPlanks() >= minPlanksNeeded() && canMakeTableNow() &&
    (have('stick') >= 2 || maxSingleSpeciesPlanks(state.inventory || {}) >= 2)
  const craftNow = async (): Promise<{ recovered: boolean; crafted?: string; tried: boolean }> => {
    for (const [item, cnt] of Object.entries(state.inventory || {})) {
      if (/_(log|stem|wood|hyphae)$/.test(item) && (cnt as number) > 0) {
        const target = item.replace(/^stripped_/, '').replace(/_(log|stem|wood|hyphae)$/, '_planks')
        await craft(target, (cnt as number) * 4)
        await refresh()
      }
    }
    if (have('crafting_table') < 1 && maxSingleSpeciesPlanks(state.inventory || {}) >= 4) { await craft('crafting_table', 1); await refresh() }
    if (have('stick') < 2 && maxSingleSpeciesPlanks(state.inventory || {}) >= 2) { await sticks(2); await refresh() }
    const { convert, iron } = pickMaterials(state.inventory || {})
    if (!hasDiamond && iron >= 3 && convert && have('crafting_table') && have('stick') >= 2 && !died) {
      await craft('iron_ingot', convert)
      await refresh()
    }
    const want = have('diamond') >= 3 ? 'diamond_pickaxe' : have('iron_ingot') >= 3 ? 'iron_pickaxe' : 'stone_pickaxe'
    if (died || dim() !== 'the_nether' || (want === 'stone_pickaxe' && !hasStone)) return { recovered: false, tried: true }
    if (have('crafting_table') >= 1 && have('stick') >= 2) {
      if (await craft(want, 1)) {
        await refresh()
        if (have(PICK) > 0) {
          // W194: если скрафтили каменную кирку и на руках ещё есть камень + палки/доски — сразу докрафчиваем 2-ю (>=262 взмахов)!
          if (want === 'stone_pickaxe' && !died && dim() === 'the_nether' &&
              have(/^(cobblestone|cobbled_deepslate|blackstone)$/) >= 3 && have('crafting_table') >= 1) {
            if (have('stick') < 2 && maxSingleSpeciesPlanks(state.inventory || {}) >= 2) { await sticks(2); await refresh() }
            if (have('stick') >= 2) { await craft('stone_pickaxe', 1); await refresh() }
          }
          log(`восстановление кирки в Аду: скрафтил ${want} из переносимых ресурсов`)
          return { recovered: true, crafted: want, tried: true }
        }
      }
    }
    return { recovered: have(PICK) > 0, tried: true }
  }
  if (hasWoodNow()) return craftNow()
  // W194 (w193-l3 s2@135м: crafting_table×1 + cobble×70 + stick×1 в crimson_forest; w193-l25 s1@28м: iron_ingot×7 + blackstone×125 в nether_wastes):
  // 1) снят устаревший запрет на рубку стеблей без золотой брони в crimson_forest/nether_wastes при отсутствии реальных врагов
  //    (в 1.21.11 пиглины НЕ агрятся на рубку стеблей);
  // 2) в золотой броне проверяем realHostiles (без нейтральных пиглинов в sit.foes), чтобы 1 нейтральный пиглин не ломал крафт!
  const hostileRe = goldOn() ? /piglin_brute|hoglin|zoglin|blaze|ghast|wither_skeleton/i : /piglin|hoglin|zoglin|blaze|ghast|wither_skeleton/i
  const realHostiles = (sit.fight?.order || []).filter((o: any) => o && hostileRe.test(String(o.name || '')) && (o.dist ?? 99) <= 20)
  const threatLv = state.tactics?.threatLevel ?? 0
  const stemThreatOk = threatLv < 1 || (goldOn() && (state.health ?? 20) >= 14 && realHostiles.length === 0 && threatLv <= 1)
  const foesOk = (sit.foes ?? 0) === 0 || (goldOn() && (state.health ?? 20) >= 14 && realHostiles.length === 0 && threatLv <= 1)
  const safeStemRec = !sit.onFire && !sit.inLava && foesOk && realHostiles.length === 0 && stemThreatOk &&
    (state.health ?? 20) >= (goldOn() ? 12 : 14) &&
    (goldOn() || !(typeof nearKnownBastion === 'function' && nearKnownBastion(28)))
  if ((!hasDiamond && !hasIron && !hasStone) || !safeStemRec) return { recovered: false, tried: false }
  // Если верстак остался стоять рядом — сначала подбираем его (экономим 4 доски = целый стебель!).
  if (have('crafting_table') < 1) {
    await act('mine', { block: 'crafting_table', count: 1, radius: 12, fair: true, dry: true, timeoutSeconds: 15 })
    await refresh()
    if (died || dim() !== 'the_nether') return { recovered: false, tried: true }
    if (hasWoodNow()) return craftNow()
  }
  const minPlanks = minPlanksNeeded()
  const missingPlanks = Math.max(minPlanks - totalPlanks(), !canMakeTableNow() ? 4 : 0)
  const stemsNeed = Math.max(1, Math.min(2, Math.ceil(missingPlanks / 4)))
  const nowMs = gameClock.now()
  const recKey = `${opts.wantIron ? 'iron:' : ''}${state.pos ? `${Math.round(state.pos.x / 8)},${Math.round(state.pos.y / 8)},${Math.round(state.pos.z / 8)}` : '?'}|${totalPlanks()}|${maxSingleSpeciesPlanks(state.inventory || {})}|${materials.iron}|${have('stick')}`
  if (recKey === lastIronPickRecoveryKey && nowMs - lastIronPickRecoveryAt < 180000) return { recovered: false, tried: false }
  lastIronPickRecoveryKey = recKey
  lastIronPickRecoveryAt = nowMs
  log(`в Аду есть ${hasDiamond ? `алмазов ${have('diamond')}` : hasIron ? `железа на ${materials.iron} слит.` : 'камень'} без ${opts.wantIron ? 'железной ' : ''}кирки — добираю ${stemsNeed} стебл.`)
  await act('mine', { block: 'crimson_stem,warped_stem', count: stemsNeed, radius: 32, dry: true, timeoutSeconds: 45 })
  await refresh()
  if (died || dim() !== 'the_nether') return { recovered: false, tried: true }
  if (!hasWoodNow()) {
    const stemRad = goldOn() ? 48 : 32
    const stemStep = goldOn() ? 40 : 24
    const beforeExp = state.pos ? { ...state.pos } : null
    const ex1 = await act('explore', { block: 'crimson_stem,warped_stem', radius: stemRad, stepDistance: stemStep, newView: true, dry: true, maxFallHp: 0, timeoutSeconds: 45 })
    await refresh()
    // W194 (w193-l25 s1@31м: explore stepDistance:40 «пути нет ни в одну из 8 сторон»): пробуем короткий шаг 16 бл.!
    const movedExp1 = beforeExp && state.pos ? Math.hypot(state.pos.x - beforeExp.x, state.pos.z - beforeExp.z) : 0
    if (!died && dim() === 'the_nether' && !hasWoodNow() && movedExp1 < 4 && /пути нет|No path/i.test(String(ex1?.detail?.note || ex1?.error || ''))) {
      await act('explore', { block: 'crimson_stem,warped_stem', radius: 48, stepDistance: 16, newView: true, dry: true, maxFallHp: 0, timeoutSeconds: 40 })
      await refresh()
    }
    if (!died && dim() === 'the_nether' && !hasWoodNow()) {
      await act('mine', { block: 'crimson_stem,warped_stem', count: stemsNeed, radius: stemRad, dry: true, timeoutSeconds: 45 })
      await refresh()
    }
  }
  if (died || dim() !== 'the_nether') return { recovered: false, tried: true }
  if (hasWoodNow()) return craftNow()
  return { recovered: false, tried: true }
}

async function enterNether (foodAlreadyPriced = false) {
  // W147/4 (r1/s1 вошёл в Ад без огнива → гхаст-смерть; погасший портал = возврат только через кровать): минимальный
  // набор при входе — огниво. Попытаться сделать его прежде, чем входить без него (цена/риск, не жёсткий запрет).
  if (!lighter()) {
    try { const { ensureFlint } = require('./portal-kit') as typeof import('./portal-kit'); await ensureFlint() } catch {}
  }
  if (!lighter()) log('огнива нет и сделать не из чего — вхожу без него (погасший портал = возврат через кровать)')
  await refresh()
  if (!foodAlreadyPriced && known.foodReturnSeconds && dim() === 'overworld') {
    const offer = foodReturnOffer()
    if (offer.forage < offer.repeat) {
      log(`возврат за едой: поиск ≈ ${Math.round(offer.forage)} с, повторный путь без пайков ≈ ${Math.round(offer.repeat)} с — за едой`)
      await stageRun('food')()
      return { status: 'done', detail: { went: false, supplyWork: true } }
    }
  }
  const fastEntry = owFastTrack() && !!known.portal && lighter()
  // W130/5: food before entering the Nether — route food when below the entry need, not only at <=1 (entered with bread×2).
  if (state.playPolicy?.mode === 'speedrun' && known.portal && dim() === 'overworld' && sit.surface && !sit.foes && !sit.inWater &&
      (have(FOOD) || 0) + (have(RAW) || 0) < netherFoodNeed() && !died && !strategyInterrupted) {
    if (have('hay_block') || have('wheat') >= 3) await routeFood({ cookRaw: false })
    else await routeHunt(12, 25)
    await refresh()
    if (died || strategyInterrupted) return { status: 'interrupted', detail: { went: false } }
  }
  if (!fastEntry && process.env.ND_NETHER_COOK === '1' && dim() === 'overworld' && !died && !sit.foes && have(RAW)) {
    await cook()
    await refresh()
    if (died || strategyInterrupted) return { status: 'interrupted', detail: { went: false } }
  }
  // W130/5 (ping-pong via the deep portal, lava death at minute 232): a return with 0 food must not climb up and
  // back down empty-handed. Recently returned from the Nether with 0 food — forage first or walk away from the
  // barren portal chunk instead of re-approaching / re-entering with empty hands.
  if (dim() === 'overworld' && !died && !fastEntry && known.portal &&
      (have(FOOD) || 0) + (have(RAW) || 0) === 0 && (state.food ?? 20) <= 12) {
    const nowMs = typeof gameClock !== 'undefined' ? gameClock.now() : 0
    const prevEntry = (enterNether as any)._lastEntry as { at: number } | undefined
    const recentReturn = !!known.foodReturnSeconds || (prevEntry && nowMs > 0 && nowMs - prevEntry.at < 30 * 60000)
    if (recentReturn) {
      log('возврат с 0 еды — не лезу наверх и обратно пустыми руками (пинг-понг глубокого портала); сначала еда или прочь от портала')
      if (sit.surface && !sit.foes) {
        if (have('hay_block') || have('wheat') >= 3) await routeFood({ cookRaw: false })
        else await routeHunt(12, 25)
        await refresh()
        if (!died && (have(FOOD) || 0) + (have(RAW) || 0) === 0 && !sit.night && !sit.dusk && typeof walkAway === 'function') {
          const angle = ((enterNether as any)._ppAngle || 0)
          ;(enterNether as any)._ppAngle = angle + Math.PI / 2
          await walkAway(64, angle)
          if (!died) await act('observe', { radius: 64 })
        }
      }
      await refresh()
      if ((have(FOOD) || 0) + (have(RAW) || 0) === 0 && (state.food ?? 20) <= 10 && !died) {
        return { status: 'interrupted', detail: { went: false, pingPongBlocked: true, foodShort: true } }
      }
    }
  }
  if (known.portal && state.pos && dim() === 'overworld' && state.pos.y < (known.portal.y ?? 64) - 5) {
    if ((known.portal.y ?? 64) < 10) {
      log(`к подземному порталу (y ${Math.round(state.pos.y)} → ${Math.round(known.portal.y)}) — на поверхность не лезу`)
      for (let k = 0; k < 3 && !died; k++) if (await goToward(known.portal, 4)) break
    } else {
      log(`к порталу из-под земли (y ${Math.round(state.pos.y)}) — сперва наверх`)
      await act('surface', { timeoutSeconds: 120, hand: false, preferPillar: true })
      await refresh()
      for (let k = 0; k < 3 && !died; k++) if (await goToward(known.portal, 4)) break
    }
  }
  // W33 (w32-l3-fullrun slot-2@143..149m): staged approach for far/deep OW portals so portal enter(120s)
  // doesn't time out 4x in a row trying to walk 320 blocks horizontally + descend 116 blocks in one RPC call!
  if (known.portal && state.pos && dim() === 'overworld' && !died && !strategyInterrupted) {
    const horizDist = () => state.pos && known.portal ? Math.hypot(known.portal.x - state.pos.x, known.portal.z - state.pos.z) : 0
    // W38-1 (w37-l3-fullrun slot-3@93..99m drowned): never break out of a night surface box (y>=50, sit.night)
    // to march >24 bl. horizontally across dark night terrain/oceans to a distant portal!
    if (sit.night && (sit.surface || state.pos.y >= 50) && horizDist() > 24 &&
        (!sit.surface || sit.foes > 0 || sit.inWater || (state.health ?? 20) < 12)) {
      log(`в Ад: ночной подход к порталу (${Math.round(horizDist())} бл.) рискован с текущей позиции — выбираю другую работу`)
      return { status: 'interrupted', detail: { went: false, nightFarPortal: true } }
    }
    if (horizDist() > 24 && typeof goToward === 'function') {
      log(`к далёкому порталу ${known.portal.x},${known.portal.y},${known.portal.z} (гориз. ~${Math.round(horizDist())} бл.) — подхожу поэтапно`)
      for (let hop = 0; hop < 4 && !died && !strategyInterrupted && dim() === 'overworld' && horizDist() > 24; hop++) {
        const beforeH = horizDist()
        await goToward({ x: known.portal.x, y: state.pos.y, z: known.portal.z }, 8)
        await refresh()
        if (horizDist() > beforeH - 6) break
      }
    }
    const dyDown = () => state.pos && known.portal ? state.pos.y - (known.portal.y ?? state.pos.y) : 0
    if (!died && !strategyInterrupted && dim() === 'overworld' && horizDist() <= 24 && dyDown() > 12 && have(/_pickaxe$/) > 0) {
      log(`над глубоким порталом ${known.portal.x},${known.portal.y},${known.portal.z} (y ${Math.round(state.pos.y)} → ${Math.round(known.portal.y)}) — спускаюсь поэтапно`)
      // W197 (w196-l3 s2@48.2м: спуск оборвался на y=-2 в 51 бл. над порталом y=-53, проигнорировав detail.ledge.other!):
      // передаём maxFallHp:0, используем альтернативное направление ledge.other и даём до 6 этапов для глубоких пещер.
      const triedDirs = new Set()
      let nextDir = null
      for (let step = 0; step < 6 && !died && !strategyInterrupted && dim() === 'overworld' && dyDown() > 10; step++) {
        const beforeY = state.pos.y
        const down = Math.min(48, Math.max(4, Math.round(dyDown() - 2)))
        const sh = await act('tunnel', { direction: 'down', length: down, timeoutSeconds: 120 })
        await refresh()
        if (sh && (sh.status === 'interrupted' || sh.code === 'TACTICAL')) break
        if (state.pos.y >= beforeY - 2) {
          const dDepth = Math.min(16, Math.max(4, Math.round(dyDown() - 2)))
          const dd = await act('dig_down', { mode: 'stairs', depth: dDepth, maxFallHp: 0, torchEvery: 0, timeoutSeconds: 120, ...(nextDir ? { direction: nextDir } : {}) })
          await refresh()
          if (dd && (dd.status === 'interrupted' || dd.code === 'TACTICAL')) break
          const altDir = dd && dd.detail && dd.detail.ledge && dd.detail.ledge.other
          if (state.pos.y >= beforeY - 2 && altDir && !triedDirs.has(altDir)) {
            triedDirs.add(altDir)
            nextDir = altDir
            const dd2 = await act('dig_down', { mode: 'stairs', depth: dDepth, maxFallHp: 0, torchEvery: 0, timeoutSeconds: 120, direction: altDir })
            await refresh()
            if (dd2 && (dd2.status === 'interrupted' || dd2.code === 'TACTICAL')) break
            const altDir2 = dd2 && dd2.detail && dd2.detail.ledge && dd2.detail.ledge.other
            nextDir = altDir2 && !triedDirs.has(altDir2) ? altDir2 : null
          } else {
            nextDir = altDir && !triedDirs.has(altDir) ? altDir : null
          }
          if (state.pos.y >= beforeY - 2) break
        }
      }
    }
  }
  // Дешёвое снаряжение на Ад до входа: W26 + W35 (w34-l3-fullrun slot-4 вошёл в Ад без iron_pickaxe -> 0 золота в бастионе!).
  // Всегда обеспечиваем целую iron_pickaxe до входа в Ад (даже на 1-м входе до открытия бастионов):
  // если железа 0..2 и мы под землёй в спокойной пещере у портала — 20с быстрый добор видимой руды со стен, затем плавка и крафт!
  const ironChestFlag = typeof ironChestTried !== 'undefined' && !!ironChestTried
  const highPicks = have(/^(iron|diamond|netherite)_pickaxe$/)
  const wornOnlyIronPick = highPicks === 1 && !have(/^(diamond|netherite)_pickaxe$/) &&
    typeof sit !== 'undefined' && Number.isFinite(sit.pickLeft) && sit.pickLeft < 60
  const hasEntryContext = ironChestFlag || (known.bastions?.length ?? 0) > 0 || !!(known && known.portal) || !!(state && state.pos)
  const bastionNeedsIronPick = hasEntryContext && (!highPicks || wornOnlyIronPick)
  const foodCountNow = () => (typeof FOOD !== 'undefined' ? have(FOOD) : 0) + (typeof RAW !== 'undefined' ? have(RAW) : 0)
  // W37-2 (w36-l3-fullrun slot-3@80..86m): break 17x portal ping-pong!
  // If we JUST entered Nether within the last 180s with 0 food and ReturnHomeForSupply sent us right back to OW
  // (still 0 food, hp<=16 or hunger<=15) because FindFood broke immediately on ND_OW_PREP_NEAR=1, walk 64 bl.
  // away from the barren portal chunk to find animals instead of bouncing back into the portal!
  if (hasEntryContext && dim() === 'overworld' && !died) {
    const nowMs = typeof gameClock !== 'undefined' ? gameClock.now() : 0
    const prevEntry = (enterNether as any)._lastEntry as { at: number; food: number; hp: number; hunger: number } | undefined
    const hungryEmpty = foodCountNow() === 0 && ((state.health ?? 20) <= 16 || (state.food ?? 20) <= 15)
    if (prevEntry && nowMs > 0 && nowMs - prevEntry.at < 180000 && prevEntry.food === 0 && hungryEmpty) {
      log('в Ад: защита от пинг-понга портала — только что вернулся с 0 еды, не прыгаю обратно с пустыми руками')
      if (sit.surface && !sit.foes && (sit.night || sit.dusk)) {
        if (have('hay_block') || have('wheat') >= 3) await routeFood({ cookRaw: false })
        else await routeHunt(12, 25)
      } else if (typeof sit !== 'undefined' && sit.surface && !sit.night && !sit.dusk && !sit.foes && typeof walkAway === 'function') {
        const angle = ((enterNether as any)._ppAngle || 0)
        ;(enterNether as any)._ppAngle = angle + Math.PI / 2
        await walkAway(64, angle)
        if (!died) await act('observe', { radius: 64 })
      }
      return { status: 'interrupted', detail: { went: false, pingPongBlocked: true } }
    }
  }
  // W37-1a + W77: always cook carried raw meat before stepping into Nether when ready FOOD < 6 or hunger < 18
  // (so ReturnHomeForSupply doesn't immediately bounce us back for food when carrying raw meat + 1 cooked meal).
  if (hasEntryContext && !fastEntry && process.env.ND_NETHER_COOK !== '1' && dim() === 'overworld' && !died &&
      !sit.foes && have(RAW) > 0 && (typeof FOOD === 'undefined' || have(FOOD) < 6 || (state.food ?? 20) < 18) &&
      typeof cook === 'function') {
    await cook()
    await refresh()
    if (died || strategyInterrupted) return { status: 'interrupted', detail: { went: false } }
  }
  // W77 (w76-l3-fullrun slot-4@77..132m: entered Nether with 1 nearly-dead stone_pickaxe + 88 cobble + 1 stick ->
  // broke pick in 2m -> bounced back to OW y=-54 -> 49m bare-handed climb): before portal ore-mining or stepping in,
  // craft spare stone_pickaxe(s) right from bag cobble+wood so we enter with >=2 picks (260+ swings) instead of snapping the last one.
  const canCraftPickWood = () => (have('crafting_table') > 0 || have(/_planks$/) + 4 * have(LOGS) >= 4) &&
    (have('stick') >= 2 || have(/_planks$/) >= 2 || have(LOGS) >= 1)
  const ensureTableForPick = async () => {
    if (have('crafting_table') >= 1) return true
    if (have(/_planks$/) < 4 && have(LOGS) >= 1) {
      const p = planksFor(); if (p) { await craft(p, 4); await refresh() }
    }
    if (!died && have(/_planks$/) >= 4) { await craft('crafting_table'); await refresh() }
    return have('crafting_table') >= 1
  }
  // Быстрый вход с почти сломанной киркой тоже окупает крафт из рюкзака. Палки на железную не тратим.
  const ironTotalNow = () => have('iron_ingot') + have('raw_iron') + Math.floor(have('iron_nugget') / 9) + 9 * have('iron_block')
  const wornWithoutIron = typeof sit !== 'undefined' && sit.pickLeft < 60 && !sit.foes && !sit.inWater && ironTotalNow() < 3
  if (hasEntryContext && ((!fastEntry && !highPicks) || wornWithoutIron) && dim() === 'overworld' && !died &&
      have('stone_pickaxe') < 2 && have(/^(cobblestone|cobbled_deepslate|blackstone)$/) >= 3 && canCraftPickWood()) {
    if (await ensureTableForPick()) {
      for (let sp = 0; sp < 2 && !died && have('stone_pickaxe') < 2 && have(/^(cobblestone|cobbled_deepslate|blackstone)$/) >= 3 &&
          (have('stick') >= 2 || have(/_planks$/) >= 2 || have(LOGS) >= 1); sp++) {
        if (have('stick') < 2) { await sticks(4); await refresh() }
        if (!died && have('stick') >= 2 && await craft('stone_pickaxe')) {
          await refresh()
          log('в Ад: скрафтил запасную stone_pickaxe из рюкзака до входа (чтобы кирка не сломалась за 2 мин в Аду)')
        } else break
      }
    }
  }
  if (bastionNeedsIronPick && dim() === 'overworld' && !died) {
    // W77: do NOT snap a lone worn stone_pickaxe (<45 swings) mining wall iron_ore when we have no wood to craft a spare!
    const pickSafeForWallIron = have(/^(stone|iron|diamond|netherite)_pickaxe$/) >= 2 ||
      have(/^(iron|diamond|netherite)_pickaxe$/) >= 1 ||
      (typeof sit !== 'undefined' && (!Number.isFinite(sit.pickLeft) || sit.pickLeft >= 45)) ||
      canCraftPickWood()
    if (ironTotalNow() < 3 && typeof sit !== 'undefined' && !sit.surface && !sit.foes && (state.health ?? 20) >= 14 &&
        have(/^(stone|iron|diamond|netherite)_pickaxe$/) > 0 && pickSafeForWallIron) {
      log(`в Ад: нет целой iron_pickaxe (железа ${ironTotalNow()}/3) — проверяю видимую железную руду у портала`)
      await act('mine', { block: 'iron_ore,deepslate_iron_ore', count: 3 - ironTotalNow(), radius: 16, dry: true, timeoutSeconds: 20 })
      await refresh()
    }
    if (!died && ironTotalNow() >= 3) {
      if (have('iron_ingot') < 3 && (have('iron_nugget') >= 9 || have('iron_block'))) {
        const { convert } = pickMaterials(state.inventory || {})
        await craft('iron_ingot', convert || Math.floor(have('iron_nugget') / 9))
        await refresh()
      }
      if (have('iron_ingot') < 3 && have('iron_ingot') + have('raw_iron') >= 3) {
        await smeltAll('raw_iron', 'iron_ingot', { max: 3 - have('iron_ingot') })
        await refresh()
      }
      if (have('iron_ingot') >= 3) {
        await ensureTableForPick()
        if (have('stick') < 2) await sticks(2)
        if (have('stick') >= 2 && await craft('iron_pickaxe')) {
          await refresh()
          log(`в Ад: скрафтил ${wornOnlyIronPick ? 'свежую запасную ' : ''}iron_pickaxe перед входом (под золото бастиона)`)
        }
      }
    }
  }
  if (!fastEntry && dim() === 'overworld' && !died) {
    const reserveIronForPick = !have(/^(iron|diamond|netherite)_pickaxe$/) &&
      (ironChestFlag || (known.bastions?.length ?? 0) > 0) && have('iron_ingot') + have('raw_iron') <= 3
    if (!reserveIronForPick && !shieldOn() && !have('shield') && have('iron_ingot') >= 1) {
      if (have(/_planks$/) < 6) { const p = planksFor(); if (p) await craft(p, 8) }
      if (have(/_planks$/) >= 6 && await craft('shield')) await act('armor')
    }
    if (!goldOn() && have('gold_nugget') >= 9) await craft('gold_ingot', Math.floor(have('gold_nugget') / 9))
    if (!goldOn() && have('gold_ingot') >= 4) await wearGold()
  }
  // Палками нельзя заменить потерянный верстак. Держим доски под него,
  // но при реальной нехватке кирок оплачиваем нужные ручки первыми.
  const prepareSticks = async (picksNeeded: number) => {
    const stone = have(/^(cobblestone|cobbled_deepslate|blackstone)$/)
    const needed = 2 * Math.min(Math.floor(stone / 3), Math.max(0, picksNeeded))
    const target = Math.max(needed, spareStickTarget(state.inventory || {}, 8))
    if (have('stick') < target) { await sticks(target); await refresh() }
  }
  if (typeof process !== 'undefined' && process.env.ND_OW_NETHER_STICKS === '1' && dim() === 'overworld' && !died) {
    // Сырое железо набора — в слитки (≈10 с за слиток в печи): минуты прочности кирки в Аду дороже.
    if (!have(/^(iron|diamond|netherite)_pickaxe$/) && have('iron_ingot') < 3 && have('iron_ingot') + have('raw_iron') >= 3) {
      await smeltAll('raw_iron', 'iron_ingot', { max: 3 - have('iron_ingot') })
    }
    if (have('iron_ingot') >= 3 && !have(/^(iron|diamond|netherite)_pickaxe$/)) {
      await sticks(2)
      if (have('stick') >= 2 && await craft('iron_pickaxe')) log('в Ад: железная кирка из слитков набора')
    }
    // ND_OW_NETHER_WOOD=1 (ne 21.10): в Аду кирки стираются к 3–13-й мин, а палок без дерева не сделать (у снимков 5730 stick×1, ни бревна) —
    // затем «домой за недостающим» и гибель наверху (17 прогонов). 8 палок или их дерево (бревно = 8 палок) — нет ни того, ни другого: крюк к
    // видимому дереву в 24 бл. (2 бревна, ≤ 40 с): палки и бревно в запас.
    if (process.env.ND_OW_NETHER_WOOD === '1' && !died && have('stick') < 8 && have(LOGS) === 0 && have(/_planks$/) < 4) {
      log('в Ад: палок мало, дерева нет — крюк к видимому дереву у портала')
      await act('mine', { block: 'any_log', count: 2, radius: 24, dry: true, timeoutSeconds: 40, netherWood: true })
      await refresh()
    }
    if (!died && have('stick') < 8) await prepareSticks(have(/^(iron|diamond|netherite)_pickaxe$/) ? 0 : 2 - have('stone_pickaxe'))
    // W28: при входе/возврате в Ад без железной/алмазной кирки с принесённым камнем и палками — докрафтить до 2 каменных кирок из рюкзака
    // (262 взмаха >= 260), чтобы не входить в Ад с 1 деревянной/изношенной киркой и не бежать обратно домой!
    if (!have(/^(iron|diamond|netherite)_pickaxe$/)) {
      const stoneHead = () => have('cobblestone') + have('cobbled_deepslate') + have('blackstone')
      for (let p = 0; p < 2 && !died && have(/^(stone|iron|diamond|netherite)_pickaxe$/) < 2 && stoneHead() >= 3 && have('stick') >= 2; p++) {
        if (!(await craft('stone_pickaxe'))) break
        await refresh()
      }
    }
    await refresh()
  }
  // W37-1b (w36-l3-fullrun slot-4@113..115m): entered Nether with 5 nearly-broken stone_pickaxes (42/260 swings total)
  // and 0 sticks because stone_pickaxe/sticks prep only ran when ND_OW_NETHER_STICKS=1 (unset in try-lab-fresh!).
  // Only runs when total pick swings < 260 (never touches prepared planks/sticks when pickaxes are already ready,
  // nor during fastEntry / ND_OW_NETHER_STICKS=1).
  if (hasEntryContext && !fastEntry && process.env.ND_OW_NETHER_STICKS !== '1' && dim() === 'overworld' && !died) {
    const swingsNow = () => typeof netherSupplyState === 'function'
      ? (netherSupplyState().pickSwings || 0)
      : (have(/^(iron|diamond|netherite)_pickaxe$/) * 250 + have('stone_pickaxe') * 130)
    const stoneHead = () => have('cobblestone') + have('cobbled_deepslate') + have('blackstone')
    if (swingsNow() < 260) {
      if (typeof sit !== 'undefined' && sit.surface && !sit.night && !sit.foes && (state.health ?? 20) >= 14 &&
          swingsNow() < 200 && have('stick') < 4 && have(LOGS) === 0 && have(/_planks$/) < 4 && !have(/^(iron|diamond|netherite)_pickaxe$/)) {
        log(`в Ад: кирок мало (~${swingsNow()} уд.) и нет дерева — быстрый добор 2 брёвен у портала`)
        await act('mine', { block: 'any_log', count: 2, radius: 24, dry: true, timeoutSeconds: 30, netherWood: true })
        await refresh()
      }
      if (!died && have('stick') < 8 && (have(LOGS) > 0 || have(/_planks$/) >= 2) && typeof sticks === 'function') {
        await prepareSticks(Math.ceil((260 - swingsNow()) / 131))
      }
      if (!died && typeof craft === 'function') {
        for (let p = 0; p < 2 && !died && stoneHead() >= 3 && have('stick') >= 2; p++) {
          const sw = swingsNow()
          if (sw >= 260) break
          if (!(await craft('stone_pickaxe'))) break
          await refresh()
          log(`в Ад: скрафтил свежую stone_pickaxe перед входом (взмахов ${sw} → +131)`)
        }
      }
    }
  }
  const res = await act('portal', { mode: 'enter', timeoutSeconds: 120, ...(lighter() ? {} : { noIgniter: true }) })
  if (dim() === 'the_nether') {
    delete known.foodReturnSeconds
    ;(enterNether as any)._timeouts = 0
    ;(enterNether as any)._key = ''
    const nowMs = typeof gameClock !== 'undefined' ? gameClock.now() : 0
    ;(enterNether as any)._lastEntry = {
      at: nowMs,
      food: foodCountNow(),
      hp: Math.round(state.health ?? 20),
      hunger: Math.round(state.food ?? 20),
      inPortal: !!(res && res.detail && res.detail.inPortal)
    }
  } else if (known.portal && state.pos && dim() === 'overworld' && !died) {
    const stopWhy = String((res && res.detail && res.detail.stopped) || (res && res.error) || '')
    const dist3 = Math.hypot(known.portal.x - state.pos.x, (known.portal.y ?? state.pos.y) - state.pos.y, known.portal.z - state.pos.z)
    if (/не дошёл.*время вышло|время вышло/i.test(stopWhy) && dist3 > 32) {
      const key = `${known.portal.x},${known.portal.y},${known.portal.z}`
      const timeouts = key === (enterNether as any)._key ? ((enterNether as any)._timeouts || 0) + 1 : 1
      ;(enterNether as any)._timeouts = timeouts
      ;(enterNether as any)._key = key
      if (timeouts >= 2 && have('water_bucket') > 0 && lighter()) {
        log(`в Ад: далёкий портал ${key} (${Math.round(dist3)} бл.) не достигнут ${timeouts}× подряд при наборе литья — сбрасываю метку для отливки ближнего`)
        known.portal = null
        ;(enterNether as any)._timeouts = 0
      }
    }
  }
  return res
}

// Пиглинам хватает любой золотой вещи: ботинки — 4 слитка, шлем — 5 (броня 1 против 2); из 4 слитков — ботинки, а не ещё одна руда.
async function wearGold () {
  const made = await craft('golden_boots')
  if (made || have(/^golden_(helmet|chestplate|leggings|boots)$/)) await act('armor')
}
// Native 1.21.11 Block.playerWillDestroy: guarded ore angers adults in the
// player AABB +16 blocks without line of sight. This is the cautious ore
// variant; the body repeats its visible-piglin check at each actual swing.
// Опасное прибытие: у портала прибытия враги (пиглины без нашего золота, хоглины, бруты, кубы магмы, иссушители, ифриты в 16 бл.,
// гаст в 40) — смерть за 2–6 мин на открытом (b0-6-1, b2-5-2, b3-6-1 14.10). Назад в портал не лечит: чанки Ада без игрока стоят,
// у рамы те же мобы (ревью Codex 14.10). Поэтому — из-под удара в толщу (закрытый карман), затем закрытым штреком на 32 бл. прочь
// от их середины; дальше дело начинается не у их стаи.
function nearKnownBastion (radius = 48): boolean {
  if (typeof known === 'undefined' || !state.pos || !known || !Array.isArray(known.bastions)) return false
  return known.bastions.some((b: any) => b && Number.isFinite(b.x) && Number.isFinite(b.z) &&
    Math.hypot(b.x - state.pos.x, b.z - state.pos.z) <= radius)
}

async function netherArrival () {
  if (dim() !== 'the_nether' || died) return
  await refresh()
  // W55 (w53-l25-ne-run slot-4@16..17m): if a stage (e.g. bastion) already entered the Nether and walked >24 bl.
  // away from the Nether portal (or into a bastion) before returning to loop.ts, do NOT trigger a stale arrival
  // ne_gold_first right next to a bastion's piglins!
  const knownRef = typeof known !== 'undefined' ? known : null
  if (knownRef?.netherPortal && state.pos && Number.isFinite(knownRef.netherPortal.x) && Number.isFinite(knownRef.netherPortal.z)) {
    const portalDist = Math.hypot(state.pos.x - knownRef.netherPortal.x, state.pos.z - knownRef.netherPortal.z)
    if (portalDist > 24) {
      log(`прибытие: тело уже в ${Math.round(portalDist)} бл. от портала Ада — пропускаю повторное прибытие/ne_gold_first`)
      return
    }
  }
  const nearBast = !!(knownRef && Array.isArray(knownRef.bastions) && state.pos &&
    knownRef.bastions.some((b: any) => b && Number.isFinite(b.x) && Number.isFinite(b.z) &&
      Math.hypot(b.x - state.pos.x, b.z - state.pos.z) <= 48))
  if (nearBast) {
    log('прибытие: рядом известный бастион — пропускаю открытое прибытие/ne_gold_first')
    return
  }
  const hp0 = state.health ?? 20
  // W25 (w24-l3-fullrun slot-4@136.3m): если портал вывел прямо в огонь/лаву или уже горим — сначала выбраться из огня,
  // а не оглядываться на золото и не запечатываться в коробку на огне!
  if (sit.inLava || sit.onFire) {
    log(`прибытие: у портала ${sit.inLava ? 'лава' : 'огонь'} — сначала выхожу из огня`)
    await act('escape_fire')
    await refresh()
    if (died || dim() !== 'the_nether') return
  }
  // Без золотой вещи — сразу в укрытие (план координатора 14.10): вслепую ne_burrow закрывает видимые проёмы у тела или уводит
  // ступенями в толщу (nether-cover.coverHere); дальше поиск идёт закрытым штреком из этой клетки.
  // И с золотыми ботинками: бруты, хоглины и гасты бьют при любом золоте (h1: брут на 1.7 мин у портала, ботинки на ногах).
  // ND_NE_GOLD_FIRST: до укрытия — оглядеться (руда на стенах видна только снаружи кармана), дальше золото — по памяти глаз.
  if (process.env.ND_NE_GOLD_FIRST === '1' && !goldOn() && !sit.inLava && !sit.onFire && (state.health ?? 20) >= 16) {
    await act('ne_gold_first', { look: true, timeoutSeconds: 10 })
    await refresh()
    if (died || dim() !== 'the_nether') return
    if (sit.inLava || sit.onFire || (state.health ?? 20) < hp0 - 1) {
      log(`прибытие: урон у портала (хп ${Math.round(hp0)}→${Math.round(state.health ?? 0)}) — выхожу из огня`)
      await act('escape_fire')
      await refresh()
      if (died || dim() !== 'the_nether') return
    }
  }
  // W159 (w158 s3@109→110.5м): observe ДО ne_burrow — внутри замурованной коробки луч зрения не видит
  // пиглинов/хоглинов снаружи, и arrivalThreat давал пустой список foes!
  const preObs = await act('observe', { radius: 40 })
  const preEnts = ((preObs.detail && preObs.detail.entities) || []).filter(e => e && e.pos)
  if (process.env.ND_NE_COVER !== '0') {
    // W168 (w167-l3 s2@51м): если бот остался прямо внутри рамки портала (inPortal:true, dist<=1 от портала),
    // НЕ замуровывать сам портал вызовом ne_burrow — иначе обратный portal(enter) упирается в собственные стены!
    const stillInArrivalPortal = typeof enterNether === 'function' && !!(enterNether as any)._lastEntry?.inPortal &&
      (!knownRef?.netherPortal || !state.pos ||
        Math.hypot(state.pos.x - knownRef.netherPortal.x, state.pos.z - knownRef.netherPortal.z) <= 1.5)
    const burrow = shouldBurrowInNether({ why: 'прибытие: сразу в укрытие', requireThreat: false })
    if (stillInArrivalPortal) {
      log('прибытие: тело ещё в клетке портала — пропускаю ne_burrow, чтобы не замуровать порог портала')
    } else if (burrow.allow) {
      const c = await act('ne_burrow', { why: 'прибытие: сразу в укрытие', ...(burrow.sealBlock ? { item: burrow.sealBlock, preferSoft: true } : {}) })
      await refresh()
      log(`прибытие: укрытие — ${(c.detail && (c.detail.how || c.detail.why)) || c.error || c.status}`)
      if (died || dim() !== 'the_nether') return
    } else if (burrow.reason === 'in-lava' || burrow.reason === 'in-fire') {
      log(`прибытие: ${burrow.reason === 'in-lava' ? 'в лаве' : 'в огне'} — не закапываюсь, выхожу из огня`)
      await act('escape_fire')
      await refresh()
      if (died || dim() !== 'the_nether') return
    } else {
      log('прибытие: без кирки и мягких блоков в коробку не закрываюсь')
    }
  }
  const ents = preEnts.length ? preEnts : (((await act('observe', { radius: 40 })).detail?.entities) || []).filter(e => e && e.pos)
  const nm = e => String(e.name || '').toLowerCase().replace(/ /g, '_')
  // W30 (w29-l3-fullrun slot-3@31m): unarmored Piglin pack at 14..24 bl. aggroes as soon as goldFirstStep descends;
  // detect within 24 bl. on arrival and tunnel 32 bl. away BEFORE goldFirstStep! W138/10: skeleton arrows <=24.
  const foes = ents.filter(e => arrivalThreat(nm(e), e.dist ?? 99, { goldOn: goldOn() }))
  if (!foes.length || !state.pos) { await goldFirstStep(); return }
  log(`опасное прибытие: ${foes.map(e => `${nm(e)} ${Math.round(e.dist)}`).join(', ')} — в толщу и штреком прочь`)
  const threatBurrow = shouldBurrowInNether({ why: 'опасное прибытие', requireThreat: false })
  if (threatBurrow.allow) await act('ne_burrow', { why: 'опасное прибытие', ...(threatBurrow.sealBlock ? { item: threatBurrow.sealBlock, preferSoft: true } : {}) })
  await refresh()
  if (died || dim() !== 'the_nether' || !state.pos) return
  const cx = foes.reduce((n, e) => n + e.pos.x, 0) / foes.length, cz = foes.reduce((n, e) => n + e.pos.z, 0) / foes.length
  const dx = state.pos.x - cx, dz = state.pos.z - cz, len = Math.hypot(dx, dz) || 1
  const p0 = { x: state.pos.x, z: state.pos.z }
  const tryDirs = [[dx / len, dz / len], [-dz / len, dx / len], [dz / len, -dx / len]]
  let moved = 0
  let escapeBlocked = false
  for (let i = 0; i < tryDirs.length && !died && dim() === 'the_nether' && state.pos; i++) {
    const [vx, vz] = tryDirs[i]
    const to = { x: Math.round(state.pos.x + vx * 32), z: Math.round(state.pos.z + vz * 32) }
    const t = await act('nether_tunnel', { x: to.x, z: to.z, radius: 4, ironOk: false, timeoutSeconds: 120 })
    await refresh()
    const tNote = String((t.detail && (t.detail.note || t.detail.stopped)) || t.error || t.status || '')
    log(`прибытие: штрек прочь к ${to.x},${to.z} — ${tNote}`)
    moved = state.pos ? Math.hypot(state.pos.x - p0.x, state.pos.z - p0.z) : 0
    escapeBlocked = moved < 6 && (t.status !== 'done' || /встал|stopped|прервано|не прошёл|opening/i.test(tNote))
    if (!escapeBlocked) break
  }
  if (died || dim() !== 'the_nether') return
  // W32 (w31-l25-ne-run slot-2@0.6m): if escape tunnel away from arrival Piglins stopped early (< 6 bl.) and we still have
  // no gold armor with Piglins nearby, burrow cleanly and skip walking straight out into ne_gold_first -> Piglin pack!
  if (escapeBlocked && !goldOn() && ((sit.foes ?? 0) > 0 || foes.some(e => nm(e) === 'piglin'))) {
    if (typeof sense === 'function') await sense()
    const b = shouldBurrowInNether({ why: 'прибытие: штрек прочь не прошёл, пиглины рядом', requireThreat: false })
    if (b.allow) {
      await act('ne_burrow', { why: 'прибытие: штрек прочь не прошёл, пиглины рядом', ...(b.sealBlock ? { item: b.sealBlock, preferSoft: true } : {}) })
      await refresh()
    }
    log('прибытие: от пиглинов штреком уйти не вышло — пропускаю открытый ne_gold_first, работаю из укрытия')
    return
  }
  await goldFirstStep()
}

// ND_NE_GOLD_FIRST=1 (поток ne 21.10, выкл.): без золота на теле — сперва золотые ботинки из видимой руды Ада закрытым штреком
// (ne_gold_first). Полный проход приносит каменную кирку без золота и брони: пиглины бьют с первой секунды (int7: 4 из 10 смертей).
async function goldFirstStep () {
  if (process.env.ND_NE_GOLD_FIRST !== '1' || died || dim() !== 'the_nether' || goldOn()) return
  const nearBast = typeof nearKnownBastion === 'function' && nearKnownBastion(48)
  if (sit.inLava || sit.onFire || (state.health ?? 20) < 16 || (sit.foes ?? 0) > 0 || (state.tactics?.threatLevel ?? 0) >= 1 || nearBast) {
    log(`прибытие: золото первым отложено (${sit.inLava ? 'лава' : sit.onFire ? 'огонь' : nearBast ? 'рядом бастион' : (sit.foes ?? 0) > 0 || (state.tactics?.threatLevel ?? 0) >= 1 ? 'угроза рядом' : `хп ${Math.round(state.health ?? 0)}`})`)
    return
  }
  if (have('gold_ingot') + 9 * have('gold_block') + Math.floor(have('gold_nugget') / 9) >= 4) { await wearGold(); await refresh(); if (goldOn()) return }
  const g = await act('ne_gold_first', { timeoutSeconds: 480 })
  // После копки status не обновляет sit: в лаве нельзя начинать закапываться.
  await sense()
  log(`прибытие: золото первым — ${(g.detail && g.detail.note) || g.error || g.status}`)
  if (!died && dim() === 'the_nether' && !goldOn() && (g.status === 'interrupted' || g.code === 'TACTICAL')) {
    if (sit.inLava || sit.onFire) { await act('escape_fire'); await sense(); return }
    const cover = shouldBurrowInNether({ why: 'золото первым прервано тактикой', requireThreat: true })
    if (cover.allow) {
      await act('ne_burrow', { why: 'золото первым прервано тактикой', ...(cover.sealBlock ? { item: cover.sealBlock, preferSoft: true } : {}) })
      await refresh()
    }
  }
  if (!died && dim() === 'the_nether' && !goldOn()) {
    const hasUsablePick = have(/_(pickaxe)$/) > 0 && (sit.pickLeft == null || sit.pickLeft >= 15)
    const toolLess = !hasUsablePick && !netherSupply.pickCraftable(netherSupplyState())
    if (toolLess) {
      log('прибытие: tool-less (кирки/крафта нет) — копать золото в Аду нечем; решение о возврате передано графу')
    } else {
      log('прибытие: золота нет — бартер отложен до добычи золота в Аду; возврат домой за золотом — низкий приоритет')
    }
  }
}

// Золото Ада — по пути, не отдельной фазой (пользователь 14.10: «можно по пути накопать, пока идёшь к нужным структурам в аду»):
// поиск и обход ведут свои отрезки и копают увиденную руду сами (fortress.goldOnTheWay). Здесь, у входа в этап bastion, —
// только то, что видно рядом (10 бл.), и не на глазах у пиглинов: копка руды злит взрослых в коробке ±16 без луча
// (Block.playerWillDestroy, 1.21.11) — враги в 24 бл. на виду, значит не трогать; без брони в бастион — закрытым штреком.
// Самородки — в слитки, броня — как хватит на 4 слитка. Пустая попытка — пауза 2 игр. мин.
let netherGoldNext = -Infinity
let nearGoldBootsAt = -Infinity
let nearGoldDryAt = -Infinity
let nearGoldDryPos = null
let goldTableStemAt = -Infinity
// ND_BAST_GOLD_ON=1 (поток bast 27.10, выкл.): золото в рюкзаке в любом виде (самородки, блок, слитки) → золотые ботинки до торга и
// хода к бастиону. Граф торговал (pearls seek) без брони: 32 слитка в рюкзаке, ботинок нет — пиглины бьют (sr27-bast-b0f слот 12:
// хп 20 → 7, «домой» и смерть в огне); 43 самородка лежали не сплавленными (b0s слот 13).
// W165 (w164-l3-fullrun s4@36..61m: носил gold_ingot×4 + gold_nugget×37 без crafting_table 25 мин и умер от пиглинов):
// сначала надеть готовую броню, при отсутствии верстака — скрафтить его из дерева/досок или безопасно добрать 1 стебель Ада
// (без спина mine crafting_table под огнём!), а при >=4 слитках ковать golden_boots СРАЗУ до плавки лишних самородков.
async function goldUp () {
  await refresh()
  if (goldOn()) return true
  const isDied = () => typeof died !== 'undefined' && !!died
  const hasAct = typeof act === 'function'
  const stObj: any = typeof state !== 'undefined' ? state : null
  const sitObj: any = typeof sit !== 'undefined' ? sit : null
  const inNether = () => typeof dim === 'function' && dim() === 'the_nether'
  const activeThreat = () => typeof hasActiveNetherThreat === 'function' ? hasActiveNetherThreat() : false
  if (hasAct && have(/^golden_(helmet|chestplate|leggings|boots)$/)) {
    await act('armor')
    await refresh()
    if (goldOn()) return true
  }
  const totalGold = have('gold_ingot') + 9 * have('gold_block') + Math.floor(have('gold_nugget') / 9)
  if (totalGold >= 4 && stObj && have('crafting_table') < 1) {
    const woodPlanksTotal = () => have(/_planks$/) + 4 * have(/_(log|stem|wood|hyphae)$/)
    const craftTableFromBag = async () => {
      if (have('crafting_table') > 0) return true
      if (woodPlanksTotal() < 4) return false
      if (have(/_planks$/) < 4) {
        for (const [item, cnt] of Object.entries(stObj.inventory || {})) {
          if (/_(log|stem|wood|hyphae)$/.test(item) && (cnt as number) > 0) {
            const target = item.replace(/^stripped_/, '').replace(/_(log|stem|wood|hyphae)$/, '_planks')
            await craft(target, 4)
            await refresh()
            if (have(/_planks$/) >= 4) break
          }
        }
      }
      if (!isDied() && have('crafting_table') < 1 && have(/_planks$/) >= 4) {
        await craft('crafting_table', 1)
        await refresh()
      }
      return have('crafting_table') > 0
    }
    await craftTableFromBag()
    const safeStemForGold = hasAct && !isDied() && inNether() && !sitObj?.onFire && !sitObj?.inLava &&
      (sitObj?.foes ?? 0) === 0 && (stObj?.tactics?.threatLevel ?? 0) < 1 && (stObj?.health ?? 20) >= 14 &&
      !activeThreat() && !(typeof nearKnownBastion === 'function' && nearKnownBastion(48))
    const nowMs = (typeof gameClock !== 'undefined' && typeof gameClock.now === 'function') ? gameClock.now() : Infinity
    const cdOk = typeof goldTableStemAt !== 'number' || nowMs - goldTableStemAt >= 120000
    if (have('crafting_table') < 1 && safeStemForGold && cdOk) {
      if (typeof goldTableStemAt === 'number') goldTableStemAt = nowMs
      if (typeof log === 'function') log('золото на ботинки есть, но верстака и дерева нет — добираю 1 видимый стебель Ада на верстак')
      await act('mine', { block: 'crimson_stem,warped_stem', count: 1, radius: 24, dry: true, timeoutSeconds: 25 })
      await refresh()
      if (!isDied() && inNether()) await craftTableFromBag()
    }
    if (have('crafting_table') < 1 && (activeThreat() || (stObj?.health ?? 20) < 12 || !!sitObj?.inLava || !!sitObj?.onFire)) {
      return false
    }
  }
  if (have('gold_ingot') >= 4) {
    await wearGold()
    await refresh()
    if (goldOn()) return true
  }
  const nowGoldMs = (typeof gameClock !== 'undefined' && typeof gameClock.now === 'function') ? gameClock.now() : 0
  const goldNoTableCool = have('crafting_table') < 1 && !!((goldUp as any)._noTableAt) && nowGoldMs > 0 && nowGoldMs - (goldUp as any)._noTableAt < 60000
  if (have('gold_ingot') < 4 && have('gold_nugget') >= 9 && !goldNoTableCool) {
    const madeIngot = await craft('gold_ingot', Math.floor(have('gold_nugget') / 9))
    if (!madeIngot && have('crafting_table') < 1 && nowGoldMs > 0) (goldUp as any)._noTableAt = nowGoldMs
  }
  if (have('gold_ingot') < 4 && have('gold_block')) await craft('gold_ingot', 9)
  if (have('gold_ingot') >= 4 && !goldNoTableCool) {
    await wearGold()
    await refresh()
    if (!goldOn() && have('crafting_table') < 1 && nowGoldMs > 0) (goldUp as any)._noTableAt = nowGoldMs
  }
  return goldOn()
}

// W9-1a: без золотой брони при >= 18 самородках (wave8-ab слот 4 носил 35/36 и пошёл к пиглинам без брони — смерть) —
// сначала добрать 1–2 видимые золотые руды / скрафтить golden_boots до выхода в зону пиглинов.
async function ensureNearGoldBoots (): Promise<boolean> {
  if (dim() !== 'the_nether' || died || goldOn() || sit.inLava || sit.onFire || (state.tactics?.threatLevel ?? 0) >= 1 || (sit.foes ?? 0) > 0 || hasActiveNetherThreat()) return goldOn()
  if (have(/^golden_(helmet|chestplate|leggings|boots)$/)) {
    await act('armor')
    await refresh()
    return goldOn()
  }
  const totalNuggets = () => have('gold_nugget') + 9 * have('gold_ingot') + 81 * have('gold_block')
  if (totalNuggets() >= 36) return await goldUp()
  if (totalNuggets() < 14 || have(/^(stone|iron|diamond|netherite)_pickaxe$/) < 1 || (state.health ?? 20) < 12) return false
  // W55 (w54-l25-ne-run slot-2@31..32m at y=40 above lava sea; w53 slot-4 near bastion):
  // never launch open ne_gold_first at lava-sea edge (y<=40) or right beside a known bastion (<=48 bl.)!
  if ((state.pos?.y ?? 64) <= 40 || (typeof nearKnownBastion === 'function' && nearKnownBastion(48))) return false
  // W14-1c: если предыдущий добор не принёс ни одного самородка на этом месте (wave13-goal слот 3: 20× спам 60с на 35/36),
  // не повторять, пока тело не сдвинулось >= 16 бл. ИЛИ не прошло >= 300с.
  if (nearGoldDryPos && state.pos) {
    const movedDry = Math.hypot(state.pos.x - nearGoldDryPos.x, state.pos.y - nearGoldDryPos.y, state.pos.z - nearGoldDryPos.z)
    if (movedDry < 16 && gameClock.now() - nearGoldDryAt < 300000) return false
  }
  if (gameClock.now() - nearGoldBootsAt < 120000) return false
  nearGoldBootsAt = gameClock.now()
  const beforeNuggets = totalNuggets()
  log(`золотые ботинки почти готовы (${beforeNuggets}/36 самородков) — добираю 1–2 золотые руды до выхода к пиглинам`)
  const g = await act('ne_gold_first', { timeoutSeconds: 60 })
  await refresh()
  if (g && (g.status === 'interrupted' || g.code === 'TACTICAL')) {
    nearGoldDryAt = gameClock.now()
    nearGoldDryPos = state.pos ? { x: state.pos.x, y: state.pos.y, z: state.pos.z } : null
    return goldOn()
  }
  // W188 (w187-l3 s2@57.6м): если ne_gold_first только что сломал золотую руду и надел ботинки,
  // пиглины в ±16 злы 30с игнорируя golden_boots — проверяем обстановку (sense) и при угрозе укрываемся!
  if (!died && dim() === 'the_nether' && goldOn() && (g?.detail?.ores ?? 0) > 0) {
    if (typeof sense === 'function') await sense()
    if (!died && dim() === 'the_nether' && (hasActiveNetherThreat() || (sit.foes ?? 0) > 0)) {
      const cover = shouldBurrowInNether({ why: 'агр пиглинов после добычи золотой руды', requireThreat: false })
      if (cover.allow) {
        log('золотые ботинки надеты после копки руды, но рядом враги — укрываюсь на время агра пиглинов')
        await act('ne_burrow', { why: 'агр пиглинов после добычи золотой руды', ...(cover.sealBlock ? { item: cover.sealBlock, preferSoft: true } : {}) })
        await refresh()
      }
    }
  }
  if (!died && dim() === 'the_nether' && !goldOn() && totalNuggets() < 36 && !hasActiveNetherThreat() && (state.health ?? 20) >= 12) {
    const o = await act('observe', { radius: 32 })
    const foes = ((o.detail && o.detail.entities) || []).filter(e => /^(piglin|piglin[ _]brute|hoglin)$/i.test(String(e.name || '')) && (e.dist ?? 99) <= 20)
    if (!foes.length && !died && dim() === 'the_nether') {
      const needOres = Math.max(1, Math.min(3, Math.ceil((36 - totalNuggets()) / 3)))
      await act('mine', { block: 'nether_gold_ore,gilded_blackstone', count: needOres, radius: 24, avoidPiglinAggro: true, timeoutSeconds: 30 })
      await refresh()
    }
  }
  if (!died && dim() === 'the_nether' && !goldOn() && totalNuggets() >= 36) await goldUp()
  if (!goldOn() && totalNuggets() <= beforeNuggets) {
    nearGoldDryAt = gameClock.now()
    nearGoldDryPos = state.pos ? { x: state.pos.x, y: state.pos.y, z: state.pos.z } : null
  } else {
    nearGoldDryAt = -Infinity
    nearGoldDryPos = null
  }
  return goldOn()
}

async function netherGold () {
  if (process.env.ND_BAST_GOLD_ON === '1' && await goldUp()) return
  await refresh()
  if (!goldOn() && have('gold_block') && have('gold_ingot') < 5) {
    await craft('gold_ingot', 9 * have('gold_block'))
    await refresh()
  }
  if (have('gold_ingot') >= 4 && !goldOn()) await wearGold()
  if (goldOn() || gameClock.now() < netherGoldNext) return
  netherGoldNext = gameClock.now() + 120000
  const o = await act('observe', { radius: 32 })
  const foes = ((o.detail && o.detail.entities) || []).filter(e => /^(piglin|piglin[ _]brute|hoglin)$/i.test(String(e.name || '')) && (e.dist ?? 0) <= 24)
  if (foes.length) { log(`золото рядом не трогаю: пиглины в ${Math.round(Math.min(...foes.map(e => e.dist ?? 99)))} бл.`); return }
  const nuggets = have('gold_nugget') + 9 * have('gold_ingot')
  const m = await act('mine', { block: 'nether_gold_ore,gilded_blackstone', count: Math.max(2, Math.min(6, Math.ceil((36 - nuggets) / 4))), radius: 10, avoidPiglinAggro: true })
  await refresh()
  if (have('gold_nugget') >= 9) await craft('gold_ingot', Math.floor(have('gold_nugget') / 9))
  if (have('gold_ingot') >= 4 && !goldOn()) await wearGold()
  if (m.detail && m.detail.dug) log(`золото рядом: руды ${m.detail.dug}, самородков ${have('gold_nugget') + 9 * have('gold_ingot') - nuggets}`)
}

// Сытость перед боем у спавнера: еда прерывается тактикой/ифритами («не поел»), а уход из боя без защиты навыка у спавнера
// гибелен (s1-post13 06.10: blaze вернулся на 19 хп, «сытость не восстановилась», ожидание тактики — смерть). Под огнестойкостью
// (или с зельем в рюкзаке) и с 12+ хп бой не откладываем.
async function fedForBlazes () {
  // W172 (w171-l25 s3@9.1м: после убийства 1-го ифрита при hp=20, food=17 на открытом мосту крепости
  // eatTo(18) снял щит ради 1 единицы сытости и бот был убит Wither Skeleton за 2с!):
  // при полном хп (>=18) и сытости >=16 (либо при активных врагах рядом с hp>=14, food>=14) не едим в открытую —
  // сам навык blaze держит щит и ест под укрытием.
  const hpNow = state.health ?? 20
  const foodNow = state.food ?? 20
  const foesNear = typeof sit !== 'undefined' ? (sit.foes ?? 0) : 0
  if (hpNow >= 18 && foodNow >= 16) return true
  if (foesNear > 0 && hpNow >= 14 && foodNow >= 14) return true
  if (await eatTo(18)) return true
  // Без огнестойкости — тот же бой (щит на залп, коробка, отход), лишь запас хп выше: недоеденная сытость — не запрет.
  return (state.health ?? 0) >= (fireResReady() ? 12 : 14)
}
async function continueFortressChoice (selection, blocked) {
  if (process.env.ND_FORTRESS_CONTINUE === '0' || process.env.ND_FORTRESS_FRONTIER === '0' || dim() !== 'the_nether' || died ||
      !known.fortress || !rodsWanted() || (state.tactics?.threatLevel ?? 0) >= 2 || blocked?.observed === undefined) return false
  const cause = netherRetryState(blocked.origin)
  if (blocked.frontier !== cause && !netherSearchFailure?.exhausted) return false
  const quote = await act('fortress', { mode:'continue',planOnly:true,timeoutSeconds:90 })
  await readMemory()
  if (cause !== netherRetryState(blocked.origin)) return true
  const plan = quote.detail?.plan
  if (quote.status !== 'done' || !plan || !Number.isFinite(plan.seconds) || plan.seconds < 0) return false
  const alternative = selection?.strategy
  if (alternative) {
    // Same expected-loss price as core/strategy.ts: 72000 ticks = 3600 seconds.
    const risk = intelligence.registry.get('FindFortress')?.estimateRisk(selection.before) ?? 0
    const price = plan.seconds + risk * 3600
    const other = alternative.estimateCost(selection.before) / 20 + alternative.estimateRisk(selection.before) * 3600
    log(`крепость: продолжение ≈${Math.round(price)} с; ${alternative.id} ≈${Math.round(other)} с`)
    if (price >= other) return false
  }
  await act('fortress', { mode:'continue',planKey:plan.key,maxCostSeconds:plan.seconds,timeoutSeconds:90 })
  await refresh(); await readMemory()
  return true
}
const netherRecoveryActions = new Map()
// q11: физические действия тела сравниваются до повторного большого поиска/пути домой.
// Неизвестность, noPath и прерывание не являются доказательством невозможности.
let netherRecoverySeconds = 90
const recoveryTrail: Array<{ x: number, y: number, z: number, t: number, key?: string }> = []
let noGiveupEmptyStreak = 0
const noGiveupTunnelDirs = new Map<string, string[]>()
async function noGiveupNether (onProgress = (_why: string) => {}) {
  const r = await act('ne_recover', { portal: known.netherPortal || null, timeoutSeconds: netherRecoverySeconds })
  await refresh(); await readMemory()
  if (died || dim() !== 'the_nether') return true
  const d = r.detail || {}
  netherRecoverySeconds = Number.isFinite(d.requiredSeconds) ? Math.max(90, Math.min(600, d.requiredSeconds)) : 90
  log('RECOVERY_SNAPSHOT ' + JSON.stringify({ pos: state.pos, hp: state.health, inventory: state.inventory,
    candidates: d.candidates, chosen: d.chosen, progressed: d.progressed, interrupted: d.interrupted, proof: d.proof }))
  log(`восстановление Ада: ${d.chosen?.kind || 'наблюдение'} — ${d.why || r.error || r.status}`)
  if (r.status === 'done' && d.impossible === true && d.proof === 'sealed-unbreakable') {
    log(`БЛОКЕР: Ад — доказана физическая невозможность: ${d.why}`)
    process.exitCode = 2
    return false
  }
  // Изменение на месте (копка туда-обратно или ручная долбёжка одного и того же блока по 18.5 с):
  // окно 3 игровые минуты (180 с), не 60 с — иначе 18.5 с цикл не успевал набрать 5 точек за минуту.
  const here = state.pos && { x: state.pos.x, y: state.pos.y, z: state.pos.z, t: gameClock.now(), key: d.chosen?.key }
  if (here) recoveryTrail.push(here)
  while (recoveryTrail.length > 6) recoveryTrail.shift()
  const nearCount = here ? recoveryTrail.filter(p => here.t - p.t < 180000 && Math.hypot(p.x - here.x, p.y - here.y, p.z - here.z) <= 3).length : 0
  const repeatSameDig = here && d.chosen?.kind === 'dig' && recoveryTrail.filter(p => here.t - p.t < 180000 && p.key && p.key === d.chosen.key).length >= 2
  const churn = nearCount >= 4 || !!repeatSameDig
  if (!d.progressed || churn) noGiveupEmptyStreak++
  else noGiveupEmptyStreak = 0
  // W25 (w24-l3-fullrun slot-3 & w24-l2-bastion slot-3,4): при осцилляции в 3 бл. или 2+ пустых ne_recover подряд
  // не ждать по 10 с в той же клетке до «12 циклов восстановления» — пробить закрытый штрек 32 бл. в новую сторону (или скрафтить кирку/отойти explore),
  // и при реальном сдвиге >= 6 бл. сбросить паузы этапов (onProgress)!
  if (churn || noGiveupEmptyStreak >= 2) {
    if (churn) log(`восстановление Ада: топтание на месте (${repeatSameDig ? `повтор ${d.chosen.key}` : `${nearCount} в 3 бл. за 3 мин`}) — не прогресс`)
    const P = known.netherPortal
    const portalClose = !!(P && state.pos && Math.hypot(P.x - state.pos.x, P.z - state.pos.z) <= 24 && Math.abs((P.y ?? state.pos.y) - state.pos.y) <= 16)
    if (churn && portalClose && !hasActiveNetherThreat()) {
      log(`восстановление Ада: портал рядом (${P.x},${P.y},${P.z}) — пробую прямой безопасный вход`)
      await act('portal', { mode: 'enter', noGiveupReturn: true, timeoutSeconds: 120 })
      await refresh()
      if (dim() !== 'the_nether' || died) { recoveryTrail.length = 0; noGiveupEmptyStreak = 0; return true }
    }
    // W27 (w26-l2-bastion slot-4@22..24m & slot-2@17..18m):
    // 1) закрытый nether_tunnel разрешён и при угрозе снаружи стены (piglin_brute на 82,79,17!), причём первым
    //    выбирается направление ПРОЧЬ от заблокированной клетки d.chosen.target;
    // 2) при 0 кирок внутри запечатанного кармана (explore: «пути нет») вызываем unstuck для выхода наружу.
    if (here && !sit.inLava && !sit.onFire && (state.health ?? 20) >= 12 && process.env.ND_NE_TUNNEL_RECOVER !== '0') {
      if (have(/^(stone|iron|diamond|netherite)_pickaxe$/) === 0 && !hasActiveNetherThreat()) {
        const rec = await tryNetherPickRecovery().catch(() => ({ recovered: false, tried: false }))
        if (rec.recovered) {
          recoveryTrail.length = 0; noGiveupEmptyStreak = 0
          noteNetherRecovery()
          onProgress('восстановление Ада: скрафтил кирку в Аду')
          return true
        }
        // W30 (w29-l25-ne-run slot-1,2): if 0 pickaxes and no stone/iron, craft an emergency wooden_pickaxe
        // from carried table + planks/sticks so the bot can break out of basalt/netherrack pockets!
        if (have(/^wooden_pickaxe$/) === 0 && have('crafting_table') > 0) {
          const stickNeed = have('stick') >= 2 ? 0 : 2
          const planksNow = have(/_planks$/) + 4 * have(/_(log|stem|wood|hyphae)$/)
          if (planksNow >= 3 + stickNeed) {
            if (have('stick') < 2) { await sticks(2); await refresh() }
            if (have('stick') >= 2 && await craft('wooden_pickaxe', 1)) {
              await refresh()
              if (have(/^wooden_pickaxe$/) > 0) {
                log('восстановление Ада: скрафтил аварийную wooden_pickaxe для выхода из кармана')
                recoveryTrail.length = 0; noGiveupEmptyStreak = 0
                noteNetherRecovery()
                onProgress('восстановление Ада: аварийная деревянная кирка')
                return true
              }
            }
          }
        }
      }
      if (have(/^(stone|iron|diamond|netherite)_pickaxe$/) > 0) {
        const cell = `${Math.round(here.x / 16)},${Math.round(here.z / 16)}`
        let tried = noGiveupTunnelDirs.get(cell) || []
        const dirs: Array<[number, number]> = [[1, 0], [0, 1], [-1, 0], [0, -1]]
        const blockedTgt = d.chosen?.target
        if (blockedTgt && Number.isFinite(blockedTgt.x) && Number.isFinite(blockedTgt.z)) {
          const bx = blockedTgt.x - here.x, bz = blockedTgt.z - here.z
          dirs.sort((a, b) => (a[0] * bx + a[1] * bz) - (b[0] * bx + b[1] * bz))
        }
        if (tried.length >= dirs.length) tried = []
        const pickDir = dirs.find(([dx, dz]) => !tried.includes(`${dx},${dz}`)) || dirs[0]
        tried.push(`${pickDir[0]},${pickDir[1]}`)
        noGiveupTunnelDirs.set(cell, tried)
        const to = { x: Math.round(here.x + pickDir[0] * 32), y: Math.round(here.y), z: Math.round(here.z + pickDir[1] * 32) }
        log(`восстановление Ада: осцилляция (${noGiveupEmptyStreak}×) — пробиваю закрытый штрек к ${to.x},${to.y},${to.z}`)
        await act('nether_tunnel', { ...to, radius: 4, ironOk: false, timeoutSeconds: 180 })
        await refresh(); await readMemory()
        if (dim() !== 'the_nether' || died) { recoveryTrail.length = 0; noGiveupEmptyStreak = 0; return true }
        const moved = state.pos ? Math.hypot(state.pos.x - here.x, state.pos.y - here.y, state.pos.z - here.z) : 0
        if (moved >= 6) {
          log(`восстановление Ада: закрытый штрек вывел из осцилляции (+${Math.round(moved)} бл.)`)
          recoveryTrail.length = 0; noGiveupEmptyStreak = 0
          noteNetherRecovery()
          onProgress('восстановление Ада: закрытый штрек вывел из осцилляции')
          return true
        }
      }
      if (!hasActiveNetherThreat()) {
        await act('explore', { block: 'crimson_stem,warped_stem,warped_nylium,crimson_nylium', newView: true, radius: 48, stepDistance: 20, timeoutSeconds: 60 })
        await refresh(); await readMemory()
        if (dim() !== 'the_nether' || died) { recoveryTrail.length = 0; noGiveupEmptyStreak = 0; return true }
        const movedExp = state.pos ? Math.hypot(state.pos.x - here.x, state.pos.y - here.y, state.pos.z - here.z) : 0
        if (movedExp >= 6) {
          log(`восстановление Ада: обзор вывел из осцилляции (+${Math.round(movedExp)} бл.)`)
          recoveryTrail.length = 0; noGiveupEmptyStreak = 0
          noteNetherRecovery()
          onProgress('восстановление Ада: обзор вывел из осцилляции')
          return true
        }
        if (have(/^(stone|iron|diamond|netherite)_pickaxe$/) === 0) {
          log('восстановление Ада: 0 кирок и нет пешего выхода — пробую unstuck из запертого кармана')
          await act('unstuck', P ? { x: P.x, y: P.y, z: P.z } : {}).catch(() => null)
          await refresh(); await readMemory()
          if (dim() !== 'the_nether' || died) { recoveryTrail.length = 0; noGiveupEmptyStreak = 0; return true }
          const movedUnstuck = state.pos ? Math.hypot(state.pos.x - here.x, state.pos.y - here.y, state.pos.z - here.z) : 0
          if (movedUnstuck >= 3) {
            log(`восстановление Ада: unstuck вывел из запертого кармана (+${Math.round(movedUnstuck)} бл.)`)
            recoveryTrail.length = 0; noGiveupEmptyStreak = 0
            noteNetherRecovery()
            onProgress('восстановление Ада: вышел из запертого кармана (unstuck)')
            return true
          }
        }
      }
    }
    if (churn) {
      await act('wait', { seconds: 10 })
      recoveryTrail.length = 0
    }
    return true
  }
  if (d.progressed) {
    noteNetherRecovery()
    onProgress('восстановление Ада: подтверждённое изменение тела или снабжения')
  }
  return true
}
async function changeNetherCause (onProgress = (_why: string) => {}) {
  if (process.env.ND_NE_NO_GIVEUP === '1' && dim() === 'the_nether' && !died) return noGiveupNether(onProgress)
  if (process.env.ND_NE_RECOVER !== '1' || dim() !== 'the_nether' || died) return false
  if ((state.tactics?.threatLevel ?? 0) >= 2) {
    const cover = netherRecoveryActions.get('threatCover')
    if (!cover || cover.observed !== netherRetryState(cover.origin) || (state.health ?? 20) <= cover.hp - 3) {
      const burrow = shouldBurrowInNether({ why: 'реальная угроза перед сменой подхода', requireThreat: false })
      if (burrow.allow) await act('ne_burrow', { why: 'реальная угроза перед сменой подхода', ...(burrow.sealBlock ? { item: burrow.sealBlock, preferSoft: true } : {}) })
      await refresh()
      netherRecoveryActions.set('threatCover', { observed: netherRetryState(), origin: state.pos && { ...state.pos }, hp: state.health ?? 20 })
    }
    await act('wait', { seconds: 3 })
    return true
  }
  // J owns the next seen fortress deck. This is the existing general scout outside that search, never a repeated failed RPC.
  for (const action of ['explore', 'home']) {
    if (action === 'home' && netherSupply.netherToolsReady(netherSupplyState()) && READY.nether() && (!fightGearWanted || fightReady())) continue
    if (action === 'home' && homeForGearState && homeForGearState.observed === netherRetryState(homeForGearState.origin)) continue
    const mark = netherRecoveryActions.get(action)
    if (mark && mark.observed === netherFailureState('netherTools', mark.origin)) continue
    const from = state.pos && { ...state.pos }
    const before = netherFailureState('netherTools', from)
    let r = null
    if (action === 'explore') {
      log('отказ: доступных целей нет — новый наблюдаемый участок, не ожидание')
      r = await act('explore', { block: only?.includes('nether') && !only.includes('pearls') ? 'nether_bricks' : 'warped_nylium', newView: true, radius: 48, stepDistance: 16, timeoutSeconds: 90 })
    } else {
      log('отказ: здесь снабжение недоступно — домой за недостающим')
      await returnFromNether()
    }
    await refresh(); await readMemory()
    if (dim() !== 'the_nether' || died) return true
    // Прерывание тактикой (reflex/tactical) — не отказ мира: угроза была временной причиной. Повтор того же разведочного хода —
    // один раз на неизменное состояние; второе прерывание при том же состоянии — уже отказ (fj2-1-b-101 16.10: explore прерван
    // reflex и сразу БЛОКЕР, этап брошен на 7-й минуте при хп 20).
    const byThreat = r && r.status === 'interrupted' && (/^(reflex|tactical|damage|low_health)$/.test(r.by?.type || '') || /reflex|tactical|тактик/.test(String(r.error || r.detail?.stopped || '')))
    if (byThreat && !strategyInterrupted) {
      const again = netherFailureState('netherTools', from)
      const prev = netherRecoveryActions.get(action + ':interrupted')
      if (!prev || prev.observed !== again) {
        netherRecoveryActions.set(action + ':interrupted', { observed: again })
        log(`разведка прервана тактикой — повторю после угрозы (${r.detail?.stopped || r.error || 'reflex'})`)
        return true
      }
    }
    netherRecoveryActions.set(action, { observed: netherFailureState('netherTools'), origin: state.pos && { ...state.pos } })
    if (action === 'home') setHomeForGearState({ observed: netherRetryState(), origin: state.pos && { ...state.pos } })
    if ((state.tactics?.threatLevel ?? 0) >= 2 || r?.detail?.found || before !== netherFailureState('netherTools', from)) return true
  }
  // Пешей дороги нет ни в одну сторону (базальтовые дельты, обрыв над лавой: nbs-5408-111 16.10 — «пути нет ни в одном направлении»
  // и БЛОКЕР на 22-й мин при хп 20): закрытый штрек на 48 бл. по стороне света, ещё не испробованной из этого места, — новый обзор
  // ценой копки. Все четыре не сдвинули тело — тогда БЛОКЕР.
  if (state.pos && have(/^(stone|iron|diamond|netherite)_pickaxe$/) > 0 && process.env.ND_NE_TUNNEL_RECOVER !== '0') {
    const here = state.pos, cell = `${Math.round(here.x / 16)},${Math.round(here.z / 16)}`
    const tried = netherRecoveryActions.get('tunnel:' + cell)?.dirs || []
    for (const [dx, dz] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
      const key = `${dx},${dz}`
      if (tried.includes(key)) continue
      tried.push(key)
      netherRecoveryActions.set('tunnel:' + cell, { dirs: tried })
      const to = { x: Math.round(here.x + dx * 48), y: Math.round(here.y), z: Math.round(here.z + dz * 48) }
      log(`отказ: пешком некуда — закрытый штрек к ${to.x},${to.y},${to.z} (новый обзор ценой копки)`)
      const t = await act('nether_tunnel', { ...to, radius: 4, ironOk: false, timeoutSeconds: 240 })
      await refresh(); await readMemory()
      if (dim() !== 'the_nether' || died) return true
      if (state.pos && Math.hypot(state.pos.x - here.x, state.pos.z - here.z) >= 8) return true
      if (t?.status === 'interrupted') return true
    }
  }
  log('БЛОКЕР: Ад — новые подходы и снабжение недоступны при том же состоянии; завершаю без пустого ожидания')
  return false
}
async function replenishNetherSupply () {
  let interrupted = false
  return netherSupply.replenishNetherTools({
    observe: async () => { await refresh(); await sense(); return { ...netherSupplyState(), pos: state.pos ? { ...state.pos } : null } },
    act: async (method, params) => {
      // W61 + W161 (w160-l3 s2@53м, s4@51м: при hp20, foes=0 в crimson_forest/nether_wastes жёсткий запрет по !goldOn()
      // гнал бота в смертельный ReturnHome; в 1.21.11 пиглины НЕ агрятся на рубку стеблей — проверяем реальных видимых врагов,
      // угрозу, огонь/лаву, запас хп >= 14 без брони (>= 12 в броне) и не рубим без брони прямо внутри бастиона <= 28 бл.).
      if ((method === 'mine' || method === 'explore') && /crimson_stem|warped_stem/.test(String(params?.block || ''))) {
        // W183 + W194 (w193-l25 s1@28м: hp=20, золото=да, nether_wastes, врагов 1..2 — нейтральный пиглин блокировал рубку стеблей):
        // в золотой броне нейтральные пиглины не враждебны — проверяем realHostiles в <=20 бл. в любом биоме Ада!
        const hostileRe = goldOn() ? /piglin_brute|hoglin|zoglin|blaze|ghast|wither_skeleton/i : /piglin|hoglin|zoglin|blaze|ghast|wither_skeleton/i
        const realHostiles = (sit.fight?.order || []).filter((o: any) => o && hostileRe.test(String(o.name || '')) && (o.dist ?? 99) <= 20)
        const threatLv = state.tactics?.threatLevel ?? 0
        // W201: в золотой броне при hp>=14 и отсутствии реальных врагов (realHostiles=0) не блокируем рубку стеблей нейтралами (threatLv<=2).
        const threatOk = threatLv < 1 || (goldOn() && (state.health ?? 20) >= 14 && realHostiles.length === 0 && threatLv <= 2)
        const foesOk = (sit.foes ?? 0) === 0 || (goldOn() && (state.health ?? 20) >= 14 && realHostiles.length === 0 && threatLv <= 2)
        const safeForStemMine = !died && !sit.onFire && !sit.inLava && foesOk && realHostiles.length === 0 &&
          threatOk && (state.health ?? 20) >= (goldOn() ? 12 : 14) &&
          (goldOn() || !(typeof nearKnownBastion === 'function' && nearKnownBastion(28)))
        if (!safeForStemMine) {
          log(`пополнение в Аду: рубка стеблей небезопасна (хп ${Math.round(state.health ?? 0)}, врагов ${sit.foes ?? 0}, биом ${state.biome || '?'}, золото ${goldOn() ? 'да' : 'нет'}) — пропускаю`)
          return { status: 'failed', code: 'UNSAFE', error: 'рубка стеблей небезопасна' }
        }
      }
      // W199 (w198-l3 s1@116.2м): AcquireNetherTools не должен уводить goto к уровню лавового моря (y<=34) и всегда ходит с maxFallHp:0!
      if (method === 'goto' && typeof params?.y === 'number' && params.y <= 34) {
        log(`пополнение в Аду: цель goto на уровне лавового моря (y=${Math.round(params.y)}<=34) — отказываю`)
        return { status: 'failed', code: 'UNSAFE', error: 'цель на уровне лавового моря (y<=34)' }
      }
      const safeParams = (method === 'goto' || method === 'explore') && dim() === 'the_nether' && params?.maxFallHp === undefined
        ? { ...params, maxFallHp: 0 }
        : params
      const result = await act(method, safeParams)
      interrupted ||= result.status === 'interrupted'
      return result
    },
    craft,
    now: () => gameClock.now(), interrupted: () => interrupted || strategyInterrupted || died, log
  })
}

export { enterNether, wearGold, goldUp, ensureNearGoldBoots, netherArrival, goldFirstStep, netherGold, fedForBlazes, continueFortressChoice, changeNetherCause, noGiveupNether,
  replenishNetherSupply, hasActiveNetherThreat, chooseBurrowSealBlock, shouldBurrowInNether, tryNetherPickRecovery, arrivalThreat }

'use strict'
// Снаряжение: еда, верстак и крафт, палки, запасные кирки, наполнители, переплавка, факелы.
import { OW_DEEP } from './flags'
import { call, sleep } from './rpc'
import { strategyInterrupted, state, sit, died, known, castSurfaceFailed, knownWater, stairEntrance } from './state'
import { log } from './log'
import { have, y, dim, LOGS, COBBLE, RAW, FOOD, PICK_IRON, planksFor, portalFar, fillersNow, nearBastion, woodNow,
  portalBuckets, lighter, shieldOn, hungerOnlyCook } from './queries'
import { sense, refresh } from './observe'
import { canWorkAtNight } from './stages/table'
import { act } from './act'
import * as gameClock from '../src/game-clock'
import { SWINGS_PER_LEVEL } from '../src/items'
import { pickMaterials, spareStickTarget } from '../src/campaign/nether-supply'
async function eatTo (target = 18, interrupted = () => false) {
  // Each iteration must confirm a rising bar or a spent item; delayed slot ACKs are not extra bites.
  while (!died && !interrupted() && (state.food ?? 20) < target && (have(FOOD) || have(RAW))) {
    const before = state.food ?? 20
    const receipt = await act('eat')
    if ((state.food ?? 20) <= before && !(receipt?.detail?.spent > 0)) break
  }
  return (state.food ?? 20) >= target
}

const TABLE_ITEMS = /_(pickaxe|sword|axe|shovel|hoe|chestplate|leggings|helmet|boots)$|^(shield|bucket|furnace|flint_and_steel|bow|chest|_bed)$|_bed$/
// W165 (w164-l3-fullrun s4@61.1m): never run crafting_table mine/reclaim under fire, active foes, or unarmored Nether damage.
function unsafeTableRecovery () {
  const hp = state.health ?? 20
  const threat = state.tactics?.threatLevel ?? 0
  const foes = sit.foes ?? 0
  const inNether = dim() === 'the_nether'
  const noGoldNether = inNether && !/golden_(helmet|chestplate|leggings|boots)/.test(JSON.stringify(state.armor || {}))
  return hp < 12 || !!sit.inLava || !!sit.onFire || foes > 0 || threat >= 2 || (noGoldNether && (hp < 18 || threat >= 1))
}
async function ensureTable ({ cooking = false } = {}) {
  if (have('crafting_table')) return true
  if (died || strategyInterrupted) return false
  const recoveryUnsafe = typeof unsafeTableRecovery === 'function'
    ? unsafeTableRecovery()
    : ((state.health ?? 20) < 12 || (typeof sit !== 'undefined' && (!!sit.inLava || !!sit.onFire || (sit.foes ?? 0) > 0)) ||
      (state.tactics?.threatLevel ?? 0) >= 2)
  if (!recoveryUnsafe) {
    const recovered = await act('mine', { block: 'crafting_table', count: 1, radius: 3, fair: true, dry: true, timeoutSeconds: 15 })
    await refresh()
    if (recovered.status === 'interrupted' || died || strategyInterrupted) return false
    if (have('crafting_table')) return true
  }
  if (have(/_planks$/) < 4) { const p = planksFor(); if (p) await act('craft', { item: p, count: 4 }) }
  // W128/s30: крафт в закрытом укрытии оценён на месте. Выход за деревом или далёким верстаком выбирает маршрут отдельно.
  if (state.dimension === 'overworld' && sit.night && sit.work?.sealed && have(/_planks$/) < 4) return false
  // ND_OW_TABLE_WOOD=1 (включается в speedrun-defaults.ts): верстаку не хватает досок — одно бревно (lumber сам решает, можно ли рубить).
  if (typeof process !== 'undefined' && process.env.ND_OW_TABLE_WOOD === '1' && have(/_planks$/) < 4 && !have(LOGS) && dim() === 'overworld') {
    // W135/s13: четыре доски уйдут на верстак. Если жарить нечем, при той же
    // безопасной рубке просим ещё одно бревно, не начиная за ним отдельный поиск.
    const fuel = cooking && sit.surface && !sit.night && !sit.dusk && !sit.foes && !sit.inWater &&
      (state.tactics?.threatLevel ?? 0) < 1 && have(COBBLE) >= 8 && !have(/^(coal|charcoal|lava_bucket)$/) &&
      !have(/^(?!crimson_|warped_).*_planks$/)
    await lumber(1, fuel ? 1 : 0)
    if (died || strategyInterrupted) return false
    if (have(/_planks$/) < 4) { const p = planksFor(); if (p) await act('craft', { item: p, count: 4 }) }
  }
  // ND_BAST_TABLE_BACK=1 (поток bast 27.10): досок нет — свой брошенный верстак (память тела, до 64 бл.), а не поход за стеблями.
  if (have(/_planks$/) < 4 && process.env.ND_BAST_TABLE_BACK === '1' && !recoveryUnsafe) {
    await act('craft', { item: 'crafting_table', ownTableBack: true, timeoutSeconds: 60 })
    await refresh()
    if (have('crafting_table')) return true
  }
  if (have(/_planks$/) < 4) return false
  for (let k = 0; k < 3 && !have('crafting_table'); k++) {
    const r = await act('craft', { item: 'crafting_table', count: 1 })
    if (r.status === 'interrupted' || died || strategyInterrupted) return false
    if (r.status === 'done') break
    await sleep(1200)
    await refresh()
  }
  return have('crafting_table') > 0
}

async function craft (item, count = 1, { localOnly = false } = {}) {
  await unclutter()
  const handIgniter = item === 'flint_and_steel' && process.env.ND_OW_IRON_HAND_IGNITER !== '0'
  if (TABLE_ITEMS.test(item) && item !== 'crafting_table' && !handIgniter) { await refresh(); if (!(await ensureTable())) return false }
  let r = await act('craft', { item, count, ...(localOnly ? { timeoutSeconds: 20 } : {}) })
  if (localOnly && r.status !== 'done') return false
  if (r.status === 'interrupted' && /_pickaxe$/.test(item) && dim() === 'the_nether') return false
  if (r.status !== 'done' && /автопилот сейчас/.test(String(r.error || ''))) {
    // W13-2c: at high TPS, a single 1500ms game-clock retry is <100ms wall time; retry cleanly until autopilot releases lock.
    for (let attempt = 0; attempt < 4 && r.status !== 'done' && /автопилот сейчас/.test(String(r.error || '')); attempt++) {
      if (died || strategyInterrupted) break
      await sleep(2000)
      r = await act('craft', { item, count })
    }
  }
  if (r.status !== 'done' && /не прибавилось|не открылся|автопилот сейчас|нужен верстак|missing ingredient/.test(String(r.error || ''))) {
    await sleep(1500)
    r = await act('craft', { item, count })
  }
  if (r.status !== 'done' && /не смог поставить|некуда поставить/.test(String(r.error || ''))) {
    // W8-3a: with 0 pickaxes in a 1-wide shaft, surface() fails instantly ("Кирки нет вовсе");
    // step 2 blocks laterally to an open floor cell so crafting_table can be placed (Slot 1 spent 7m spinning here!).
    if (!have(/_pickaxe$/) && state.pos) {
      const p0 = { x: Math.floor(state.pos.x), y: Math.floor(state.pos.y), z: Math.floor(state.pos.z) }
      for (const [dx, dz] of [[2, 0], [-2, 0], [0, 2], [0, -2]]) {
        await act('goto', { x: p0.x + dx, y: p0.y, z: p0.z + dz, range: 1, timeoutSeconds: 12, surface: false })
        await refresh()
        if (state.pos && Math.hypot(state.pos.x - p0.x, state.pos.z - p0.z) >= 1) break
      }
    } else {
      await act('surface', { timeoutSeconds: 60, preferPillar: true })
    }
    await refresh()
    r = await act('craft', { item, count })
  }
  if (r.detail && r.detail.tableBack === false) {
    await refresh()
    const note = String(r.detail.note || '')
    const recoveryUnsafeNow = () => typeof unsafeTableRecovery === 'function'
      ? unsafeTableRecovery()
      : ((state.health ?? 20) < 12 || (typeof sit !== 'undefined' && (!!sit.inLava || !!sit.onFire || (sit.foes ?? 0) > 0)) ||
        (state.tactics?.threatLevel ?? 0) >= 2)
    if (recoveryUnsafeNow()) {
      log(`верстак не забираю под угрозой (${note.slice(0, 80)}) — оставляю на месте`)
    } else {
      const m = /crafting_table@(-?\d+),(-?\d+),(-?\d+)/.exec(note)
      if (!have('crafting_table') && m) {
        // W126/s23: на клетке дропа уже стоим. Освобождаем слот, иначе goto мог надстроить 13 блоков под собой.
        const p = state.pos
        if (p && Math.floor(p.x) === +m[1] && Math.floor(p.y) === +m[2] && Math.floor(p.z) === +m[3]) await unclutter()
        else await act('goto', { x: +m[1], y: +m[2], z: +m[3], range: 0, timeoutSeconds: 20, surface: false })
      }
      await refresh()
      if (!have('crafting_table') && !recoveryUnsafeNow()) await act('mine', { block: 'crafting_table', count: 1, radius: 12, timeoutSeconds: 30 })
      await refresh()
      if (!have('crafting_table') && !recoveryUnsafeNow()) {
        await act('craft', { item: 'crafting_table', ownTableBack: true, timeoutSeconds: 30 })
        await refresh()
      }
      if (!have('crafting_table') && (have(/_planks$/) >= 4 || have(LOGS) >= 1)) await ensureTable()
      if (!have('crafting_table')) log(`верстак не вернул (${note.slice(0, 120)}) — новый сделаю из запаса`)
    }
  }
  return r.status === 'done' && !(r.detail && r.detail.need)
}

async function sticks (n) {
  if (have('stick') >= n) return
  if (have(/_planks$/) < 2) { const p = planksFor(); if (p) await craft(p, 4) }
  if (have(/_planks$/) < 2) return
  await craft('stick', Math.max(4, n - have('stick')))
}

async function sticksReserve () {
  await refresh()
  const stickWant = 12
  if (known.portal && portalFar() < 48 && (have(COBBLE) < 24 || have('stick') < stickWant)) {
    const item = [
      !have('crafting_table') && 'crafting_table',
      have('stick') < stickWant && 'stick,any_wood,any_planks',
      have(COBBLE) < 24 && 'cobblestone,cobbled_deepslate,blackstone'
    ].filter(Boolean).join(',')
    await act('chest_take', { item, count: 32, visibleOnly: true })
    await refresh()
  }
  if (!died && !strategyInterrupted && have('stick') < stickWant) {
    if (have(/_planks$/) < 6 && !have(LOGS)) { await sense(); if (dim() === 'overworld' && sit.surface && !sit.night) await lumber(4) }
    await sticks(spareStickTarget(state.inventory || {}, stickWant))
  }
}

async function spares (wantSwings = 200, { carriedStoneOnly = false } = {}) {
  await refresh()
  await sense()
  const stoneFromBag = async (target: number) => {
    if (!have(/^(iron|diamond|netherite)_pickaxe$/) || died || strategyInterrupted || dim() !== 'overworld' || have(COBBLE) < 3 || !have('crafting_table')) return
    // Keep an iron pick for bastion gold. A diamond pick can cover the same reserve and still mine ordinary rock.
    const picks = sit.picks
    const reserve = Array.isArray(picks) ? Math.min(250, Math.max(0, ...picks.filter(p => PICK_IRON.test(p.name)).map(p => p.left))) : 0
    const swings = Array.isArray(picks) && picks.length ? picks.reduce((n, p) => n + (carriedStoneOnly || p.name !== 'wooden_pickaxe' ? p.left : 0), 0) - reserve :
      (have(/^(stone|diamond|netherite)_pickaxe$/) ? target : 0)
    const stone = carriedStoneOnly ? Math.min(have(COBBLE), Math.max(0, fillersNow() - 8)) : have(COBBLE)
    const handles = have('stick') + 4 * Math.floor((have(/_planks$/) + 4 * have(LOGS)) / 2)
    const count = Math.min(Math.ceil((target - swings) / 131), Math.floor(stone / 3), Math.floor(handles / 2))
    if (count < 1) return
    if (have('stick') < 2 * count) await sticks(2 * count)
    const affordable = Math.min(count, Math.floor(have('stick') / 2))
    const before = have('stone_pickaxe')
    if (!died && !strategyInterrupted && affordable && await craft('stone_pickaxe', affordable, { localOnly: carriedStoneOnly })) {
      await refresh(); await sense()
      if (carriedStoneOnly) log(`запас проходки: было ${swings}/${target} ударов без резерва для золота, каменных кирок +${have('stone_pickaxe') - before}`)
    }
  }
  if (carriedStoneOnly) { await stoneFromBag(wantSwings); return }
  // W7: если уже нашли >= 3 алмаза и нет алмазной кирки — куём diamond_pickaxe (1561 удар, ломает обсидиан и глубинный сланец)
  // сразу, если верстак/палки уже в кармане, не тратя время на лишнюю рубку леса ради каменных кирок.
  if (!died && !(typeof strategyInterrupted !== 'undefined' && strategyInterrupted) &&
      !have('diamond_pickaxe') && have('diamond') >= 3) {
    const hasTableWood = have('crafting_table') > 0 || have(/_planks$/) + 4 * have(LOGS) >= 4
    const hasStickWood = have('stick') >= 2 || have(/_planks$/) >= 2 || have(LOGS) >= 1
    if (hasTableWood && hasStickWood) {
      if (have('stick') < 2) { await sticks(4); await refresh() }
      if (have('stick') >= 2 && await craft('diamond_pickaxe')) {
        log('запас кирок: скрафтил алмазную кирку из найденных алмазов')
        await refresh()
        await sense()
      }
    }
  }
  // W6-4a: если на/у поверхности перед глубоким спуском (wantSwings) не хватает дерева/палок на нужное число кирок
  // (слот 1: stick×3, planks×1 -> хватило лишь на 1 кирку, кончились на y=-14!), сначала нарубить 4–6 брёвен!
  const needSwings0 = Math.max(0, wantSwings - (sit.pickLeft ?? 0))
  const needPicks0 = Math.ceil(needSwings0 / 131)
  const sticksTotal = () => have('stick') + 4 * Math.floor((have(/_planks$/) + 4 * have(LOGS)) / 2)
  const woodNeeded = needPicks0 > 0 && sticksTotal() < needPicks0 * 2
  // W8-2a/W8-3a + W159 + W176 + W201: trigger surface wood reserve at wantSwings >= 210 (leaves default spares(200) untouched!)
  // and stock >= 32 planks-equiv (8 logs) on calm daytime surface so DeepLavaPortal descent + Nether enter with plenty of sticks/picks!
  const woodPlanksNow = have(LOGS) * 4 + have(/_planks$/)
  const deepWoodShort = wantSwings >= 210 && !have('diamond_pickaxe') && (
    ((sit.pickLeft ?? 0) < 260 && have(LOGS) < 2 && sticksTotal() < Math.max(4, needPicks0 * 2)) ||
    ((woodPlanksNow < 12 || !have('crafting_table')) && (sit.pickLeft ?? 0) < wantSwings) ||
    (typeof lumber === 'function' && sit.surface && !sit.night && (sit.foes ?? 0) === 0 &&
      (typeof y !== 'function' || y() >= 40) &&
      (woodPlanksNow < 32 || !have('crafting_table')))
  )
  if ((woodNeeded || deepWoodShort) && typeof dim === 'function' && dim() === 'overworld' && !sit.night && !died &&
      !(typeof strategyInterrupted !== 'undefined' && strategyInterrupted) && (sit.surface || (typeof y === 'function' && y() >= 50)) &&
      typeof lumber === 'function') {
    // lumber принимает итоговый запас. Передача дефицита при 4 из 8 брёвен
    // давала команду «иметь 4» и пропускала пополнение ещё на поверхности.
    const wantLogs = deepWoodShort ? 8 : Math.min(8, Math.max(4, Math.ceil(Math.max(0, needPicks0 * 2 - have('stick')) / 8) + 2))
    if (typeof log === 'function') log(`кирки (${sit.pickLeft ?? 0}/${wantSwings}), дерева/палок мало (${sticksTotal()} палок) — добываю ${wantLogs} брёвен перед спуском`)
    await lumber(wantLogs)
    await refresh()
    if (!have('crafting_table') && typeof ensureTable === 'function') await ensureTable()
    await sense()
  }
  // W5-3b: перед глубоким спуском (wantSwings >= 250, напр. DeepLavaPortal) переплавить имеющиеся >= 3 raw_iron
  // при наличии угля (или >= 2 брёвен) и скрафтить iron_pickaxe — ускоряет копку глубинного сланца в 1.5× и проходит gold/redstone/diamond руду!
  if (wantSwings >= 250 && !died && !(typeof strategyInterrupted !== 'undefined' && strategyInterrupted) &&
      typeof dim === 'function' && dim() === 'overworld' && !have(PICK_IRON) &&
      have('iron_ingot') + have('raw_iron') >= 3 && (have('iron_ingot') >= 3 || have(/^(coal|charcoal)$/) >= 1 || have(LOGS) >= 2)) {
    const hasTableWood = have('crafting_table') > 0 || have(/_planks$/) + 4 * have(LOGS) >= 4
    const hasStickWood = have('stick') >= 2 || have(/_planks$/) >= 2 || have(LOGS) >= 1
    if (hasTableWood && hasStickWood) {
      if (have('iron_ingot') < 3 && have('raw_iron') > 0 && typeof smeltAll === 'function') {
        await smeltAll('raw_iron', 'iron_ingot', { max: 3 - have('iron_ingot'), fetchCoal: false })
        await refresh()
      }
      if (have('iron_ingot') >= 3 && !have(PICK_IRON)) {
        if (have('stick') < 2) await sticks(4)
        await refresh()
        if (have('stick') >= 2 && await craft('iron_pickaxe')) {
          log('глубокий спуск: скрафтил железную кирку из принесённого железа')
          await refresh()
          await sense()
        }
      }
    }
  }
  // W162: before a deep descent (wantSwings >= 200) while carrying an iron_pickaxe, craft up to 2 stone_pickaxes
  // (262 expendable swings) from carried cobble+sticks so y=65->-54 + deep cast never burns the sole iron_pickaxe.
  await stoneFromBag(Math.min(Array.isArray(sit.picks) && typeof sticks === 'function' ? 262 : 131, wantSwings))
  if ((sit.pickLeft ?? 0) >= wantSwings) return
  const netherSpare = typeof dim === 'function' && dim() === 'the_nether'
  const expendablePick = /^(wooden|golden|stone)_pickaxe$/
  if (netherSpare && have(expendablePick) && have(COBBLE) < 3 && have('iron_ingot') < 3 && have('diamond') < 3) {
    const missingHead = 3 - have(COBBLE)
    if (!died && !strategyInterrupted && (sit.foes ?? 0) === 0 && (sit.pickLeft ?? 0) > 0) {
      const mined = await act('mine', { block: 'blackstone,cobblestone,cobbled_deepslate', count: missingHead, radius: 6, fair: true, dry: true, timeoutSeconds: 12 })
      await refresh()
      if (mined?.status === 'interrupted' || died || strategyInterrupted) return
    }
    // The existing pick can expose the missing stone. Unspent planks can buy
    // two stone handles per plank or replace a lost table along the route.
    if (have(COBBLE) < 3 && (sit.pickLeft ?? 0) >= 3 - have(COBBLE)) return
  }
  if (have('stick') < 2 && have(/_planks$/) < 2 && !have(LOGS) && typeof dim === 'function' && dim() === 'overworld' && !sit.night && !died && (sit.surface || (typeof y === 'function' && y() >= 50))) {
    log(`кирки на исходе (${sit.pickLeft ?? 0}), дерева нет — добываю брёвна на палки`)
    await lumber(4)
    await refresh()
  }
  const maxCrafts = Math.max(3, Math.min(6, Math.ceil(Math.max(0, wantSwings - (sit.pickLeft ?? 0)) / 131)))
  if (have('stick') < Math.min(8, maxCrafts * 2) && (have(/_planks$/) >= 2 || have(LOGS))) await sticks(Math.min(8, Math.max(4, maxCrafts * 2)))
  for (let i = 0; i < maxCrafts; i++) {
    await sense()
    if ((sit.pickLeft ?? 0) >= wantSwings) break
    if (have('stick') < 2) { if (have(/_planks$/) >= 2 || have(LOGS)) await sticks(4); else break }
    // W7: алмазная кирка (1561 удар) приоритетнее железной и каменной при наличии >= 3 алмазов.
    if (!have('diamond_pickaxe') && have('diamond') >= 3 && have('stick') >= 2) {
      if (await craft('diamond_pickaxe')) continue
    }
    // W3-3b: если уже есть 3 слитка железа и нет железной кирки — сразу куём железную;
    // беречь последние 2 палки ради сырой руды только пока текущая кирка не на критическом исходе (>= 80 ударов),
    // иначе DeepLavaPortal встаёт на y=3 с 42 ударами и 214 булыжника + 3 палками!
    if (!have(PICK_IRON) && have('iron_ingot') >= 3 && have('stick') >= 2) {
      if (await craft('iron_pickaxe')) continue
    }
    if ((sit.pickLeft ?? 0) >= 80 && !have(PICK_IRON) && (have('iron_ingot') + have('raw_iron') > 0 || have('iron_nugget') >= 9) && have('stick') + 4 * Math.floor(have(/_planks$/) / 2) < 4 && !have(LOGS)) break
    if (have(COBBLE) >= 3) {
      if (!(await craft('stone_pickaxe'))) break
    } else if (have('diamond') >= 3 && have('stick') >= 2) {
      if (!(await craft('diamond_pickaxe'))) break
    } else if (have('iron_ingot') >= 3 && have('stick') >= 2) {
      if (!(await craft('iron_pickaxe'))) break
    } else {
      if (netherSpare && have(expendablePick) && (sit.pickLeft ?? 0) >= 3 - have(COBBLE)) break
      if (have(/_planks$/) < 3) { const p = planksFor(); if (p) await craft(p, 4) }
      if (have(/_planks$/) < 3 || !(await craft('wooden_pickaxe'))) break
    }
  }
}

// Защита предпортального набора (W2-4b / W8-2a / W201): перед входом в Ад гарантировать верстак,
// >= 8 брёвен (или >= 32 досок-эквивалента) и лучшую кирку (алмазная при >= 3 алмазах, железная при >= 3 железа).
async function ensurePreNetherKit () {
  const NE_WOOD_PLANKS = 4
  const NE_WOOD_LOGS = 1
  const woodOkNow = () => (have(LOGS) * 4 + have(/_planks$/)) >= 32
  const woodReserveMet = () => have(/_planks$/) >= NE_WOOD_PLANKS || have(LOGS) >= NE_WOOD_LOGS
  const shieldPresent = () => have('shield') > 0 || /shield/.test(JSON.stringify(state.offHand || ''))
  const plankFromLog = () => {
    const inv = state.inventory || {}
    const logs = Object.keys(inv).filter(k => inv[k] > 0 && LOGS.test(k))
    const log = logs.find(k => !/^stripped_/.test(k)) || logs[0]
    return log ? log.replace(/^stripped_/, '').replace(/_(log|stem)$/, '_planks') : null
  }
  await refresh()
  if (dim() !== 'overworld' || died || strategyInterrupted) {
    return { table: have('crafting_table') > 0, ironPick: have(PICK_IRON) > 0, woodOk: woodOkNow(), woodReserveOk: woodReserveMet() }
  }
  await sense()
  if (died || strategyInterrupted) {
    return { table: have('crafting_table') > 0, ironPick: have(PICK_IRON) > 0, woodOk: woodOkNow(), woodReserveOk: woodReserveMet() }
  }
  const reclaimOrCraftTable = async () => {
    if (have('crafting_table')) return true
    if (died || strategyInterrupted) return false
    await ensureTable()
    await refresh()
    if (have('crafting_table')) return true
    const kitRecoveryUnsafe = () => typeof unsafeTableRecovery === 'function'
      ? unsafeTableRecovery()
      : ((state.health ?? 20) < 12 || (typeof sit !== 'undefined' && (!!sit.inLava || !!sit.onFire || (sit.foes ?? 0) > 0)) ||
        (state.tactics?.threatLevel ?? 0) >= 2)
    if (!kitRecoveryUnsafe() && !died && !strategyInterrupted) {
      await act('mine', { block: 'crafting_table', count: 1, radius: 12, fair: true, dry: true, timeoutSeconds: 20 })
      await refresh()
    }
    if (!have('crafting_table') && !kitRecoveryUnsafe() && !died && !strategyInterrupted) {
      await act('craft', { item: 'crafting_table', ownTableBack: true, timeoutSeconds: 45 })
      await refresh()
    }
    if (!have('crafting_table') && (have(/_planks$/) >= 4 || have(LOGS) >= 1) && !died && !strategyInterrupted) {
      await ensureTable()
      await refresh()
    }
    return have('crafting_table') > 0
  }
  const needIronPick = () => !have(PICK_IRON) && (pickMaterials(state.inventory || {}).iron + have('raw_iron') >= 3)
  // 1) Попробовать вернуть (R3, R12, свой верстак из памяти) или скрафтить верстак из уже имеющегося.
  await reclaimOrCraftTable()
  // 2) Если не хватает дерева (меньше 4 брёвен и 12 досок) или нет верстака — добрать в верхнем мире, пока безопасно.
  if ((!woodOkNow() || !have('crafting_table')) && !died && !strategyInterrupted) {
    const wantLogs = 8
    // Если замену кирки и верстака уже можем оплатить, докупаем запас
    // только из видимого рядом дерева. Портал не ждёт дальнего поиска.
    const extraStock = have('crafting_table') > 0 && woodReserveMet() && spareStickTarget(state.inventory || {}, 2) === 2
    // W141 fix 6/7: кап попыток добора — повторные вызовы ensurePreNetherKit не залокиждают «дерева мало» 77×.
    // Счётчик на состоянии кампании; после капа идём в Ад с тем, что есть (дерево — цена, не жёсткий ворот).
    const st = state as any
    // W142 P5: инкремент только при фактической рубке (не когда пропущена под землёй/ночью — neither
    // branch ran); сброс при успехе (дерева достаточно) и при смене измерения (контекст).
    if (woodOkNow()) st._ndLumberAttempts = 0
    else if (st._ndLumberDim !== undefined && st._ndLumberDim !== dim()) st._ndLumberAttempts = 0
    st._ndLumberDim = dim()
    const attempts = Number(st._ndLumberAttempts) || 0
    if (attempts >= 6) {
      log(`перед Адом: добор дерева ограничен (кап ${6} попыток) — досок ${have(/_planks$/)}/${NE_WOOD_PLANKS}, брёвен ${have(LOGS)}/${NE_WOOD_LOGS}`)
    } else {
      let chopped = false
      if (sit.surface || (y() >= 50 && !sit.night)) {
        log(`перед Адом: дерева мало (брёвен ${have(LOGS)}, досок ${have(/_planks$/)}, верстак ${have('crafting_table')}) — добираю до ${wantLogs} брёвен`)
        await lumber(wantLogs, 0, { explore: !extraStock })
        await refresh()
        chopped = true
      } else if (!sit.night && y() >= 0 && have(/_pickaxe$/) > 0 && (!have('crafting_table') || (have(LOGS) === 0 && have(/_planks$/) < 4))) {
        const { toSurface }: typeof import('./underground') = require('./underground')
        if (await toSurface(2)) {
          await lumber(wantLogs)
          await refresh()
          chopped = true
        }
      }
      if (chopped) st._ndLumberAttempts = attempts + 1
    }
    await reclaimOrCraftTable()
  }
  // 3) Скрафтить алмазную (>= 3 алмаза) или железную кирку (>= 3 железа, переплавить сырьё при нужде).
  if (!have('diamond_pickaxe') && have('diamond') >= 3 && !died && !strategyInterrupted) {
    await reclaimOrCraftTable()
    await sticks(2)
    await refresh()
    if (have('crafting_table') && have('stick') >= 2) {
      if (await craft('diamond_pickaxe')) log('перед Адом: скрафтил алмазную кирку из 3 алмазов')
    }
  }
  if (needIronPick() && !died && !strategyInterrupted) {
    if (have('iron_ingot') < 3 && (have('iron_nugget') >= 9 || have('iron_block'))) {
      const { convert } = pickMaterials(state.inventory || {})
      await craft('iron_ingot', convert || Math.floor(have('iron_nugget') / 9))
      await refresh()
    }
    if (have('iron_ingot') < 3 && have('raw_iron') > 0) {
      await smeltAll('raw_iron', 'iron_ingot', { max: 3 - have('iron_ingot'), fetchCoal: false })
      await refresh()
      // W171 (w170-l3-fullrun s1@21m: crafting table did not open at portal/water rim -> 3x smelt failed with
      // iron_ingot×1 + raw_iron×2 -> entered Nether without iron_pickaxe -> instant ReturnHomeForSupply):
      // step 4 bl. off the obstructed rim on calm surface and retry smelting once so iron_pickaxe crafts cleanly.
      if (have('iron_ingot') < 3 && have('raw_iron') > 0 && sit.surface && !(sit.foes ?? 0) && !died && !strategyInterrupted && state.pos) {
        log('перед Адом: плавка железа не пошла на этой клетке — отхожу на 4 бл. и повторяю')
        await act('goto', { x: Math.round(state.pos.x + 4), z: Math.round(state.pos.z + 4), range: 2, surface: 'strict', timeoutSeconds: 15 })
        if (!died && !strategyInterrupted) {
          await smeltAll('raw_iron', 'iron_ingot', { max: 3 - have('iron_ingot'), fetchCoal: false })
          await refresh()
        }
      }
    }
    if (have('iron_ingot') >= 3 && !have(PICK_IRON)) {
      await reclaimOrCraftTable()
      await sticks(2)
      await refresh()
      if (have('crafting_table') && have('stick') >= 2) {
        if (await craft('iron_pickaxe')) log('перед Адом: скрафтил железную кирку из 3 слитков железа')
      }
    }
  }
  // 4) После крафта кирки снова гарантировать, что верстак остался в рюкзаке (вернуть до R12 / ownTableBack / перекрафтить).
  await refresh()
  if (!have('crafting_table')) await reclaimOrCraftTable()
  // W165 + W172 (w171-l3 s2/s3/s4 entered Nether with 0 wood -> early ReturnHomeForSupply):
  // right before entering a lit 10/10 portal, craft up to 3–4 stone_pickaxes from carried stone + wood,
  // preserving an unspendable 12-plank wood reserve (once >= 2 expendable stone pickaxes are ready) so the bot
  // enters the Nether with >= 12–16 planks for 8+ additional stone pickaxes from carried cobble/deepslate!
  const stoneBag = () => have(/^(cobblestone|cobbled_deepslate|blackstone)$/)
  const woodPlanksEq = () => have(/_planks$/) + 4 * have(LOGS)
  const wantStonePicks = stoneBag() >= 24 && woodPlanksEq() + Math.floor(have('stick') / 2) >= 20 ? 4 : 3
  if (have('stone_pickaxe') < wantStonePicks && stoneBag() >= 3 && !died && !strategyInterrupted) {
    await reclaimOrCraftTable()
    if (have('crafting_table')) {
      const maxByStone = Math.floor(stoneBag() / 3)
      const reservePlanks = have('stone_pickaxe') >= 2 ? 12 : 4
      const spendableWoodPlanks = Math.max(0, woodPlanksEq() - reservePlanks)
      const handlesAvail = have('stick') + 4 * Math.floor(spendableWoodPlanks / 2)
      const need = Math.min(wantStonePicks - have('stone_pickaxe'), maxByStone, Math.floor(handlesAvail / 2))
      if (need >= 1) {
        if (have('stick') < 2 * need) await sticks(2 * need)
        await refresh()
        const affordable = Math.min(need, Math.floor(have('stick') / 2), Math.floor(stoneBag() / 3))
        if (!died && !strategyInterrupted && affordable >= 1 && await craft('stone_pickaxe', affordable)) {
          await refresh()
          log(`перед Адом: скрафтил запасные stone_pickaxe×${affordable} из рюкзака (итого stone_pickaxe×${have('stone_pickaxe')})`)
        }
      }
    }
  }
  // W132/8: перед бастионом гарантировать >= 1 расходуемую кирку (stone/wooden/golden) — кирка не должна быть тупиком
  // (блэкстоун не ломается без кирки; W132/8: добит brute без расходуемой кирки). Куём из рюкзака: булыжник+палки или доски+палки.
  const expendableOk = () => have(/^(wooden|golden|stone)_pickaxe$/) > 0
  if (!expendableOk() && !died && !strategyInterrupted) {
    await reclaimOrCraftTable()
    if (have('stick') < 2) await sticks(2)
    await refresh()
    if (have('crafting_table') && have('stick') >= 2 && have(/^(cobblestone|cobbled_deepslate)$/) >= 3 && await craft('stone_pickaxe')) {
      await refresh(); log('перед бастионом: скрафтил запасную stone_pickaxe (расходуемая кирка)')
    } else if (have('crafting_table') && have('stick') >= 2 && have(/_planks$/) >= 3 && await craft('wooden_pickaxe')) {
      await refresh(); log('перед бастионом: скрафтил запасную wooden_pickaxe')
    }
  }
  if (expendableOk() && !died && !strategyInterrupted && have('stick') < 2 &&
      spareStickTarget(state.inventory || {}, 2) >= 2) { await sticks(2); await refresh() }
  // Единый предпортальный контракт: если в рюкзаке есть сырое/готовое и сытость < 18 — доесть до регена до входа.
  if (!died && !strategyInterrupted && (state.food ?? 20) < 18 && have(FOOD) > 0) {
    await eatTo(18)
    await refresh()
  }
  if (!shieldPresent() && !died && !strategyInterrupted && (have('iron_ingot') >= 1 || have('raw_iron') > 0)) {
    await reclaimOrCraftTable()
    if (have('iron_ingot') < 1 && have('raw_iron') > 0) {
      await smeltAll('raw_iron', 'iron_ingot', { max: 1, fetchCoal: false })
      await refresh()
    }
    if (have(/_planks$/) < 6) {
      const p = plankFromLog()
      if (p) { await craft(p, 4 * Math.ceil((6 - have(/_planks$/)) / 4)); await refresh() }
    }
    if (have('crafting_table') && have(/_planks$/) >= 6 && have('iron_ingot') >= 1) {
      if (await craft('shield')) { await refresh(); log('перед Адом: скрафтил щит (6 досок + 1 слиток железа)') }
    }
  }
  // W174 (w173-l3 s1@10m entered Nether with 0 food -> instant 12m ReturnHomeForSupply & NO_FOOD=94):
  // when portal is ready on calm daytime OW surface with 0 food in bag and hp>=16, do one fast (<=20s) local
  // check for visible passive animals or melons within 24 bl. (<50ms if none visible — preserves 10m entry tempo!).
  const foodRePre = typeof FOOD !== 'undefined' ? FOOD : /^(cooked_[a-z_]+|bread|baked_potato|golden_carrot|apple|carrot|melon_slice|sweet_berries)$/
  const rawRePre = typeof RAW !== 'undefined' ? RAW : /^(beef|porkchop|mutton|chicken|rabbit|cod|salmon|potato)$/
  if (!died && !strategyInterrupted && dim() === 'overworld' && typeof known !== 'undefined' && !!known.portal &&
      sit.surface && !sit.night && !sit.inWater && !(sit.foes ?? 0) && (state.health ?? 20) >= 16 &&
      !have(foodRePre) && !have(rawRePre)) {
    const obs = await act('observe', { radius: 32 })
    if (!died && !strategyInterrupted) {
      const ents = Array.isArray(obs?.detail?.entities) ? obs.detail.entities : []
      const blks = Array.isArray(obs?.detail?.blocks) ? obs.detail.blocks : []
      const nearPrey = ents
        .filter((e: any) => e && /^(cow|pig|sheep|chicken|rabbit|mooshroom)$/i.test(String(e.name || '')) && (e.dist ?? 99) <= 24)
        .sort((a: any, b: any) => (a.dist ?? 99) - (b.dist ?? 99))[0]
      const nearMelon = blks.some((b: any) => b && b.name === 'melon' && (b.dist ?? 99) <= 24)
      if (nearMelon) {
        log('перед Адом: 0 еды, рядом видны арбузы — быстро добираю (≤15 с)')
        await act('mine', { block: 'melon', count: 3, radius: 24, dry: true, timeoutSeconds: 15 })
        await refresh()
      } else if (nearPrey) {
        const preyKind = String(nearPrey.name).toLowerCase()
        log(`перед Адом: 0 еды, рядом виден ${preyKind} (${Math.round(nearPrey.dist ?? 0)} бл.) — быстро добираю (≤20 с)`)
        await act('fight', { target: preyKind, timeoutSeconds: 20, retreatAtHealth: 10, purpose: 'food' })
        await refresh()
      }
    }
  }
  await refresh()
  return { table: have('crafting_table') > 0, ironPick: have(PICK_IRON) > 0, woodOk: woodOkNow(), woodReserveOk: woodReserveMet(),
    expendablePick: have(/^(wooden|golden|stone)_pickaxe$/) > 0, planksOk: have(/_planks$/) >= 4, shield: shieldPresent() }
}

// S1f: запас блоков в Аду (незерак под ногами — везде): без него не встаёт ни коробка отхода, ни столб обзора (s1f-B0b-1: мост и
// штрек разведки съели 127 булыжника за 3 мин, через 4 мин «на коробку блоков нет (0)» под шаром гаста — падение в лаву). Перед
// разведкой и ходом к спавнеру/бастиону — добрать до want, если меньше min. ND_NE_FILLERS=0 — выкл.
let fillersRetryAt = 0
async function netherFillers (min = 24, want = 48) {
  if (process.env.ND_NE_FILLERS === '0' || dim() !== 'the_nether' || died) return
  if (fillersNow() >= min || (state.pos && nearBastion(state.pos, 90)) || gameClock.now() < fillersRetryAt) return
  const before = fillersNow()
  const r = await act('mine', { block: 'netherrack', count: want - before, radius: 16, timeoutSeconds: 60 })
  await refresh()
  // Не добыл (незерака на виду нет: мост над лавой, крепость) — не повторять до следующих 2 игр. мин (s1f-C1-1: 6 пустых попыток подряд).
  if (fillersNow() <= before) fillersRetryAt = gameClock.now() + 120000
  log(`запас блоков в Аду: ${before} → ${fillersNow()}${r.error ? ' — ' + String(r.error).slice(0, 80) : ''}`)
}

// W158: убран ночной/подземный climbOutForWood (вытаскивал бота ночью на поверхность);
// счётчик lumberNoLogStreak просто останавливает livelock «не вижу any_log» под землёй/в воде.
let lumberNoLogStreak = 0
async function lumber (want = 10, extra = 0, { explore = true } = {}) {
  await refresh()
  if (want <= 0) return
  const stock = () => have(LOGS) + Math.floor(have(/_planks$/) / 4)
  for (let i = 0; i < 3 && stock() < want; i++) {
    await sense()
    // Под кроной небо закрыто листвой — «не на поверхности», а брёвна вот они (cl-h 14.10: спуск за железом с 2 брёвнами,
    // внизу «плавить нечем» и кирки кончились). Глубоко под землёй (y < 50) — не рубить.
    if ((!sit.surface && y() < 50) || (sit.night && !canWorkAtNight())) return
    if ((lumberNoLogStreak >= 2 && !sit.surface) || sit.inWater) {
      if (sit.inWater) lumberNoLogStreak++
      return
    }
    const m = await act('mine', { block: 'any_log', count: want - stock() + extra, radius: 40, timeoutSeconds: 180 })
    if (died || strategyInterrupted || m.status === 'interrupted' || stock() >= want || !explore) return
    if (m.detail && m.detail.dug) { lumberNoLogStreak = 0; continue }
    const e = await act('explore', { block: 'any_log', radius: 48, stepDistance: 60, timeoutSeconds: 90 })
    if (!(e.detail && e.detail.found)) { lumberNoLogStreak++; return }
    const at = e.detail?.at
    if (at && state.pos && Math.hypot(at.x - state.pos.x, at.z - state.pos.z) > 36) {
      await act('goto', { x: at.x, z: at.z, range: 8, surface: 'strict', timeoutSeconds: 45 })
    } else if (/уже видно/.test(String(e.detail?.note || ''))) {
      return
    }
  }
}

async function unclutter () {
  await sense()
  // W55 (w53-l25-ne-run slot-1@29m: pack(tidy) fired on fire at hp=4 and burned hp 4->2 before escape_fire:DIED):
  // never tidy inventory while burning, in lava, low HP (<12), or with hostiles nearby!
  if ((typeof died !== 'undefined' && died) || sit.inLava || sit.onFire || (state.health ?? 20) < 12 || (sit.foes ?? 0) > 0) return
  if ((sit.free ?? 36) < 8) {
    const netherrack = dim() === 'the_nether' ? 128 : 64
    const extra = ['quartz:0', 'wildflowers:0', 'bone_meal:0']
    if (have(/^(iron|diamond|netherite)_sword$/) > 0) extra.push('stone_sword:0', 'wooden_sword:0', 'golden_sword:0')
    if (have(/^stone_pickaxe$/) >= 2 || have(/^(diamond|netherite)_pickaxe$/) > 0) {
      // W130/s5: smeltAll вызывает уборку до выбора топлива. Не выбрасывать последнюю
      // деревянную кирку, когда её можно сжечь для плавки металла.
      const keepFuel = have(/^raw_(iron|gold)$/) > 0 && !have(/^(coal|charcoal|lava_bucket)$/)
      extra.push(keepFuel ? 'wooden_pickaxe:1' : 'wooden_pickaxe:0')
    }
    await act('pack', { mode: 'tidy', also: `cobblestone:128, cobbled_deepslate:128, netherrack:${netherrack}, raw_copper:0, copper_ingot:0, leaf_litter:0, magma_block:0, nether_brick_fence:0, nether_bricks:0, crafting_table:1, furnace:1, bowl:1, leather:0, lapis_lazuli:0, ${extra.join(', ')}` })
  }
}
async function reserve () {
  await sense()
  if ((!sit.surface && y() < 50) || sit.night || dim() !== 'overworld') return
  if (typeof process !== 'undefined' && process.env.ND_OW_FAST_KIT === '1' && !known.portal) {
    // O: запас дерева на набор — тот же woodFloor 4, что у этапа iron; спуск (descend → reserve) рубил до 10 (owC7-01: 8 брёвен, 2 игр. мин).
    if (woodNow() < 4) await lumber(4)
  } else if (woodNow() < (OW_DEEP ? 4 : 8)) await lumber(OW_DEEP ? 6 : 10)
  await refresh()
  if (!have('crafting_table')) await ensureTable()
}

async function ensurePick () {
  await refresh()
  // W154 (#10, diag r3/s2 «кирки нет и не из чего» при deepslate×243, y−50): кирка стёрта/отсутствует, а
  // булыжник/deepslate в рюкзаке — каменная кирка крафтится из имеющегося камня (3 stone_like + 2 палки,
  // recipe 1.21.11; cobbled_deepslate/blackstone входят в minecraft:stone_tool_materials), а не «не из чего».
  // Стёртая расходная кирка + камень — замена для худших условий, не отказ (гибкость 06.10). Порог стирания
  // 60 уд. — тот же, что NE_PICK_WORN_SWINGS / nether-trip wornWithoutIron.
  const wornPick = have(/_pickaxe$/) > 0 && sit.pickLeft != null && sit.pickLeft < 60
  if (have(/_pickaxe$/) > 0 && !wornPick) return true
  if (have(/_planks$/) < 9 && have(LOGS)) { const p = planksFor(); if (p) await craft(p, Math.min(16, have(LOGS) * 4)) }
  await refresh()
  if (!have('crafting_table') && have(/_planks$/) >= 4) await craft('crafting_table')
  if (have('crafting_table')) {
    await sticks(2)
    // стёртая кирка ещё в рюкзаке — «нет кирки» правда только когда её вовсе нет; замена не собралась → не отказ.
    if (have('stick') < 2) return have(/_pickaxe$/) > 0
    if (have(COBBLE) >= 3 && await craft('stone_pickaxe')) return true
    if (have(/_planks$/) >= 3 && await craft('wooden_pickaxe')) return true
  }
  await refresh()
  return have(/_pickaxe$/) > 0
}

async function bucketOnTheWay (t) {
  if (!have(/bucket$/) && have(/^(raw_iron|iron_ingot)$/) >= 3) {
    await smeltAll('raw_iron', 'iron_ingot', { fetchCoal: true, max: ironToSmelt() })
    if (have('iron_ingot') >= 3 && !have(/bucket$/)) await craft('bucket')
  }
  if (!have('bucket') || have('water_bucket')) return
  const why = String((t && t.detail && t.detail.stopped) || '')
  const wet = /вода (?:у|на) (-?\d+),(-?\d+),(-?\d+)/.exec(why)
  const r = await act('bucket', { fluid: 'water', radius: 24 })
  if (have('water_bucket')) { log('вода по пути: ведро полное'); return }
  const q = wet ? { x: +wet[1], y: +wet[2], z: +wet[3] } : (knownWater && state.pos && Math.hypot(knownWater.x - state.pos.x, knownWater.y - state.pos.y, knownWater.z - state.pos.z) <= 8 ? knownWater : null)
  if (q && !(r.detail && r.detail.need)) {
    await act('portal', { mode: 'cast', waterHint: q, timeoutSeconds: 90 })
    if (have('water_bucket')) log(`вода по пути: окно у ${q.x},${q.y},${q.z} — ведро полное`)
  }
}

async function mineSeenAll (block, maxDist = 24, remaining = null) {
  const names = block.split(',').map(s => s.trim())
  const boundedIron = remaining && process.env.ND_OW_IRON_MEMORY !== '0'
  const cleared = new Set<string>()
  for (let i = 0; i < 3; i++) {
    const before = boundedIron ? remaining() : Infinity
    const count = boundedIron ? Math.min(8, before) : 8
    if (count <= 0) return
    let spots = []
    try {
      const r: any = await call('mine_seen', { limit: 40 })
      spots = (r.detail && r.detail.spots) || []
    } catch { return }
    // S8c (вслепую железо только копкой): виденная руда до 8 по высоте и 24 бл. (было 4 и 16 — жила в стене пещеры рядом
    // оставалась). ND_IRON_WIDE=0 — прежнее.
    const wide = process.env.ND_IRON_WIDE !== '0'
    const levelOk = p => !OW_DEEP || (Math.abs(((p.at && p.at.y) ?? y()) - y()) <= (wide ? 8 : 4) && (p.fromMe ?? 99) <= (wide ? 24 : 16))
    const s = spots.find(p => !cleared.has(JSON.stringify(p.at)) && names.includes(p.name) && (p.fromMe ?? 99) <= maxDist &&
      (boundedIron || (levelOk(p) && (p.why !== 'в прямой видимости' || (p.fromMe ?? 99) <= 5))))
    if (!s) return
    const r = await act('mine_seen', { at: s.at, ...(boundedIron ? { count } : {}), timeoutSeconds: 120 })
    if (r.status !== 'done' || died) return
    if (boundedIron && remaining() >= before) {
      // Блок честно проверен и вычеркнут: причина изменилась, следующая жила ещё не пробовалась.
      if (process.env.ND_IRON_STALE_LEDGER === '1' && r.detail?.gone?.length) cleared.add(JSON.stringify(s.at))
      else return
    }
  }
}

const ironToSmelt = () => {
  if (!((OW_DEEP || process.env.ND_OW_FAST_KIT === '1' && dim() === 'overworld') && !known.portal)) return Infinity
  const noShield = process.env.ND_OW_FAST_KIT !== '1' && !have('shield') && !(state.offHand && /shield/.test(JSON.stringify(state.offHand)))
  const wantB = portalBuckets()
  const need = 3 * Math.max(0, wantB - have(/bucket$/)) + (lighter() ? 0 : 1) + (noShield ? 1 : 0) + (castSurfaceFailed && !have(PICK_IRON) ? 3 : 0)
  return Math.max(0, need - have('iron_ingot'))
}
async function smeltAll (from, into, { fetchCoal = false, max = Infinity } = {}) {
  await refresh()
  if (!have(from) || max <= 0) return
  const target = have(into) + Math.min(have(from), max)
  const left = () => Math.min(have(from), Math.max(0, target - have(into)))
  // W59 (w58-l25-ne-run slot-3@19.1m): never open a furnace under fire, lava, foes, tactical threat, or low HP in Nether!
  const smeltUnsafe = () => {
    const sNow = typeof sit !== 'undefined' ? sit : null
    const dNow = typeof died !== 'undefined' && died
    const intr = typeof strategyInterrupted !== 'undefined' && strategyInterrupted
    return !!(dNow || intr || sNow?.onFire || sNow?.inLava || (sNow?.foes ?? 0) > 0 ||
      ((state.tactics?.threatLevel ?? 0) >= 1 && (!RAW.test(from) || !hungerOnlyCook())) ||
      (typeof dim === 'function' && dim() === 'the_nether' && (state.health ?? 20) < 12))
  }
  if (smeltUnsafe()) return
  await unclutter()
  if (!have('furnace')) await ensureTable({ cooking: RAW.test(from) })
  // W175 (w174-l3 s1@12.2m: after 7/7 iron with 3 oak_logs in bag, fetchCoal ran mine(coal_ore, radius:32) off an
  // 8-bl. cliff into underground water -> Drowned): skip coal detour when ND_OW_PLANK_FUEL already has enough surplus
  // planks to smelt left(), and when underground coal IS needed bound minY=y-4 (keeping W4-4c radius=32) so we never dive off cliffs!
  const keepPlanksFuel = have('crafting_table') ? 4 : 8
  const logCntFuel = typeof LOGS !== 'undefined' ? have(LOGS) : have(/_(?:log|stem)$/)
  const surplusPlanksFuel = Math.max(0, logCntFuel * 4 + have(/_planks$/) - keepPlanksFuel)
  const hasPlankFuel = process.env.ND_OW_PLANK_FUEL === '1' && /^raw_(iron|gold)$/.test(from) &&
    (typeof dim !== 'function' || dim() === 'overworld') && surplusPlanksFuel * 1.5 >= left()
  if (fetchCoal && !hasPlankFuel && have(/^(coal|charcoal)$/) * 8 < left()) {
    const underground = !(typeof sit !== 'undefined' && sit?.surface)
    await mineSeenAll('coal_ore,deepslate_coal_ore', 24)
    if (have(/^(coal|charcoal)$/) * 8 < left()) {
      const minYOpt = underground && typeof y === 'function' && Number.isFinite(y()) ? { minY: Math.floor(y()) - 4 } : {}
      await act('mine', { block: 'coal_ore,deepslate_coal_ore', count: 3, radius: 32, ...minYOpt, timeoutSeconds: 60 })
    }
  }
  const inv = () => Object.keys(state.inventory || {})
  const cooking = RAW.test(from)
  const fireLogs = inv().filter(k => LOGS.test(k) && !/crimson|warped/.test(k)).reduce((n, k) => n + have(k), 0)
  // ND_OW_PLANK_FUEL=1 (ow 27.10): руду набора — прямо на досках (доска — 1.5 предмета), без угля из досок: древесный уголь — лишняя
  // плавка 10–26 с у печи ради экономии одного бревна (телеметрия sr27: в каждом прогоне перед железом).
  if (!have(/^(coal|charcoal)$/) && !have('lava_bucket') && left() >= 4 && fireLogs >= 5 &&
      !(process.env.ND_OW_PLANK_FUEL === '1' && /^raw_(iron|gold)$/.test(from) && dim() === 'overworld')) {
    const want = Math.min(Math.ceil(left() / 8), fireLogs - 4)
    if (want > 0) {
      if (have(/_planks$/) * 1.5 < want) { const p = planksFor(); if (p) await craft(p, 4) }
      const plank = inv().find(k => /_planks$/.test(k) && !/^(crimson|warped)_/.test(k))
      if (plank) await act('smelt', { item: 'charcoal', count: want, fuel: plank, timeoutSeconds: 120 })
    }
    await refresh()
  }
  for (let i = 0; i < 3 && left() > 0; i++) {
    if (smeltUnsafe()) break
    await unclutter()
    const coal = have(/^(coal|charcoal)$/) > 0
    const logK = inv().find(k => LOGS.test(k) && (!cooking || !/crimson|warped/.test(k)) && have(k) > 0)
    let plankK = inv().find(k => /_planks$/.test(k) && (!cooking || !/^(crimson|warped)_/.test(k)) && have(k) > 0)
    // Еда нужна телу сейчас. Печь/верстак уже проверяются перед топливом;
    // четыре будущих бревна не должны запрещать готовку имеющегося мяса.
    // Бревно превращается в четыре доски: в печи это вчетверо больше топлива.
    if (cooking && !coal && !have('lava_bucket') && logK && (plankK ? have(plankK) : 0) * 1.5 < left()) {
      await craft(planksFor(logK), 4)
      plankK = inv().find(k => /_planks$/.test(k) && !/^(crimson|warped)_/.test(k) && have(k) > 0)
    }
    // Сырое железо/золото — узкое место маршрута (ведро, огниво, кирка): запас дерева на будущее — одно бревно или две доски,
    // остальное в печь. Прежний резерв 4 бревна / 8 досок без ND_OW_DEEP запрещал плавку вовсе (cl-b 14.10: 6 сырого железа,
    // «плавить нечем», подъём за деревом под озеро и 5-минутная пауза этапа).
    const metal = /^raw_(iron|gold)$/.test(from)
    const keepLogs = cooking ? 0 : metal ? 1 : 4
    // Без верстака в рюкзаке держим минимум 6 досок (4 на верстак + 2 на палки), иначе плавка сжигала последние доски до 2
    // и крафт ведра/кирки молча отказывал навсегда.
    const keepPlanks = cooking ? 0 : metal ? (have('crafting_table') ? 2 : 6) : 8
    // Бревно в доски перед печью: доска горит 1.5 предмета, бревно — тоже 1.5, а досок из него четыре.
    if (metal && !coal && have(LOGS) >= 1 && (have(/_planks$/) - keepPlanks) * 1.5 < left()) {
      // ND_OW_PLANK_FUEL: досок сразу на всю плавку (8 руды — 6 досок), а не по 4 — иначе вторая плавка на остаток.
      const boards = process.env.ND_OW_PLANK_FUEL === '1' ? Math.min(4 * have(LOGS), 4 * Math.ceil((Math.ceil(left() / 1.5) + keepPlanks - have(/_planks$/)) / 4)) : 4
      const p = planksFor(); if (p) { await craft(p, Math.max(4, boards)); plankK = inv().find(k => /_planks$/.test(k) && !/^(crimson|warped)_/.test(k) && have(k) > 0) }
    }
    const stickK = metal && have('stick') > 4 ? 'stick' : null
    const spareWoodenPick = metal && have('wooden_pickaxe') > 0 && have(/^(stone|iron|diamond|netherite)_pickaxe$/) > 0 ? 'wooden_pickaxe' : null
    const wood = have('lava_bucket') ? 'lava_bucket'
      : cooking && plankK ? plankK
      : metal && plankK && have(/_planks$/) > keepPlanks ? plankK
      : (logK && have(LOGS) > keepLogs) ? logK
        : (plankK && have(/_planks$/) > keepPlanks) ? plankK
          : spareWoodenPick || stickK
    if (!coal && !wood) { log(`плавить ${from} нечем: угля нет, а дерево — запас на глубину`); break }
    if (smeltUnsafe()) break
    // Деревянная кирка плавит один предмет. Остаток партии можно доплавить палками, сохранив две на новую кирку.
    const count = !coal && wood === 'wooden_pickaxe' ? 1 : left()
    const r = await act('smelt', { item: into, count, fuel: coal ? undefined : wood, timeoutSeconds: 400 })
    await refresh()
    if ((typeof died !== 'undefined' && died) || (typeof strategyInterrupted !== 'undefined' && strategyInterrupted) || r.status === 'interrupted' || r.code === 'TACTICAL' || smeltUnsafe()) break
    if (metal && /печки нет/.test(String(r.error || '')) && process.env.ND_OW_IRON_FURNACE !== '0' && dim() === 'overworld') {
      if (died || strategyInterrupted || r.status === 'interrupted') break
      if (have(COBBLE) < 8) {
        const stone = await act('mine', { block: 'stone', count: 8 - have(COBBLE), radius: 32, dry: true, timeoutSeconds: 120 })
        if (died || strategyInterrupted || stone.status === 'interrupted') break
        if (have(COBBLE) < 8) await act('dig_down', { mode: 'stairs', depth: 6, torchEvery: 0, timeoutSeconds: 120 })
      }
      if (died || strategyInterrupted || have(COBBLE) < 8) break
    } else if (!metal && /печки нет/.test(String(r.error || ''))) {
      break
    }
    if (r.status === 'failed' && /не из чего плавить|нужен верстак|некуда поставить печь/.test(String(r.error || ''))) break
    if (r.status !== 'done' && !coal && !wood) break
  }
}

async function lightUp () {
  await refresh()
  if (have('torch') >= 8 || have(/^(coal|charcoal)$/) >= 2) return torches()
  if (have(LOGS) < 4) return
  await unclutter()
  if (!have('furnace')) await ensureTable()
  if (have(/_planks$/) < 2) { const p = planksFor(); if (p) await craft(p, 4) }
  const plank = Object.keys(state.inventory || {}).find(k => /_planks$/.test(k) && !/^(crimson|warped)_/.test(k))
  if (plank) await act('smelt', { item: 'charcoal', count: 2, fuel: plank, timeoutSeconds: 90 })
  await torches()
}

async function torches () {
  await refresh()
  const materials = process.env.ND_OW_TORCH_MATERIALS === '1' && dim() === 'overworld'
  const fuel = have(/^(coal|charcoal)$/)
  if (have('torch') >= 16 || fuel < (materials ? 1 : 2)) return
  // W120/s23: из трёх палок одну можно отдать на свет, две нужны для замены последней каменной кирки.
  const pickIronRe = typeof PICK_IRON !== 'undefined' ? PICK_IRON : /^(iron|diamond|netherite)_pickaxe$/
  const logsRe = typeof LOGS !== 'undefined' ? LOGS : /_log$|_stem$/
  const needPick = have('iron_ingot') + have('raw_iron') >= 3 || (materials && have('stone_pickaxe') === 1)
  const reserved = needPick && !have(pickIronRe) && !have(logsRe) && have(/_planks$/) < 2 ? 2 : 0
  if (reserved && have('stick') <= reserved) return
  await sticks(materials ? Math.min(2, fuel) : 2)
  const count = materials ? 4 * Math.min(2, have('stick') - reserved, have(/^(coal|charcoal)$/)) : 8
  if (count > 0) await craft('torch', count)
}

export { eatTo, ensureTable, craft, sticks, sticksReserve, spares, ensurePreNetherKit, netherFillers, lumber, unclutter, reserve,
  ensurePick, bucketOnTheWay, mineSeenAll, ironToSmelt, smeltAll, lightUp, torches }

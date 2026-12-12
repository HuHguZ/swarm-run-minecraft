'use strict'
// Еда: охота, кровать, готовка, печь на обратном пути.
import { OW_DEEP } from './flags'
import { state, sit, died, known, dangerZone, stairEntrance, foodSpentMs, huntWool, wantBeds, setHunting } from './state'
import { log } from './log'
import { have, y, dim, LOGS, COBBLE, RAW, FOOD, netherFoodHave, planksFor, hungerOnlyCook } from './queries'
import { sense, refresh } from './observe'
import { weakAndHungry, netherFoodNeed, nightWork, FOOD_CAP_MS, entrySupplies, foodShort } from './stages/table'
import { act, duringNightTrip } from './act'
import { nightGuard, recoverGuard } from './guards'
import { walkAway } from './travel'
import { craft, unclutter, smeltAll, ensurePick } from './kit'
import { toSurface } from './underground'
import { ROUTE_COOKED_HUNGER, routeCookedHunger } from './route-wiring'
import * as gameClock from '../src/game-clock'
async function foodRun () {
  // S: a cancelled wood action may already have delivered the recipe. Buy the carried pick before a food walk;
  // do not search for extra wood or fund an optional reserve from this food step.
  if (process.env.ND_OW_STARTER === '1' && dim() === 'overworld' && state.playPolicy?.mode === 'speedrun' &&
      !known.portal && !died && !have(/_pickaxe$/) && have(LOGS) * 4 + have(/_planks$/) >=
      (have('crafting_table') ? 0 : 4) + 3 + 2 * Math.ceil(Math.max(0, 2 - have('stick')) / 4)) {
    await ensurePick()
    if (died) return
  }
  await cook()
  await makeBed()
  const woolMax = () => Math.max(0, ...Object.entries(state.inventory || {}).filter(([k]) => /_wool$/.test(k)).map(([, v]) => Number(v)))
  const wantWool = () => !entrySupplies() && (huntWool || !have(/_bed$/)) && have(/_bed$/) + Math.floor(woolMax() / 3) < wantBeds
  if (!foodShort() && !wantWool()) return
  await sense()
  // W35 (w34-l3-fullrun slot-4@120.9m): after returning from Nether at night with critically low HP (<=10),
  // do not march into dark caves/surface hunting for food straight into zombies.
  if (typeof known !== 'undefined' && known.portal && typeof dim === 'function' && dim() === 'overworld' && sit.night && (state.health ?? 20) <= 10) {
    log(`еда: возврат из Ада ночью при хп ${Math.round(state.health ?? 0)} — в темноту за едой не выхожу`)
    return 'night-deferred'
  }
  if (process.env.ND_OW_FOOD_VISIBLE === '1' && !known.portal && dim() === 'overworld' && !sit.surface && (state.food ?? 20) >= 8 &&
      !weakAndHungry() && !(have(/bucket$/) && have(/^(flint_and_steel|fire_charge)$/))) { log('еда: до набора портала с глубины за охотой не поднимаюсь — сытость хватает'); return }
  if (OW_DEEP && known.portal && !sit.surface && y() < 40 && netherFoodHave() >= netherFoodNeed()) { log(`еды ${netherFoodHave()} — на вход в Ад хватает, с глубины за запасом не поднимаюсь`); return }
  // В спидране охоту уже выбрал граф по цене; старый общий бюджет не отменяет его шаг без действий.
  const deepEarly = OW_DEEP && !known.portal && state.playPolicy?.mode !== 'speedrun'
  if (deepEarly && /frozen|peaks|ice_spikes|snowy_slopes|grove/.test(String(state.biome || ''))) { log(`охота: ${state.biome} — рыхлый снег, звери редки; без охоты`); return }
  const remaining = deepEarly ? Math.max(0, FOOD_CAP_MS - foodSpentMs) : 120000
  if (deepEarly && remaining < 10000 && !weakAndHungry()) { log('охота: бюджет до портала (3 мин) исчерпан'); return }
  const deadline = gameClock.now() + (deepEarly ? Math.min(60000, remaining) : 120000)
  // W130/s6: враг у только что закрытой норы теперь за потолком. Как в tunnelAway,
  // сместим выход хотя бы на 5 блоков. Резервируем кирку на обратный подъём.
  const danger = sit.night && !sit.surface && sit.work?.roof && dangerZone
  if (danger && danger.exitAttempt < 4 && gameClock.now() < danger.until && dim() === 'overworld' &&
      state.pos && !sit.inWater && !sit.foes && Math.hypot(state.pos.x - danger.x, state.pos.z - danger.z) < 5) {
    const depth = danger.y - state.pos.y
    const length = Math.min(10, Math.floor(((sit.pickLeft || 0) - depth - 2) / 2))
    if (depth > 0 && depth <= 3 && length >= 5) {
      const target = stairEntrance || known.portal || danger
      const dx = target.x - state.pos.x, dz = target.z - state.pos.z
      const toward = Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? 1 : 3) : (dz > 0 ? 2 : 0)
      const direction = ['north', 'east', 'south', 'west'][(toward + danger.exitAttempt++) % 4]
      log(`еда: у выхода были враги — смещаюсь под крышей на ${length} бл. (${direction})`)
      const step = await act('tunnel', { direction, length, nightWork: true, torchEvery: have('torch') ? 8 : 0, timeoutSeconds: 60 })
      await sense()
      if (died || step.status === 'interrupted' || sit.foes || sit.inWater || !state.pos ||
          Math.hypot(state.pos.x - danger.x, state.pos.z - danger.z) < 5) return 'night-deferred'
    }
  }
  if (!(await toSurface(4, deadline))) { log('за едой не вышел на поверхность — сначала устранить причину подъёма'); return }
  await unclutter()
  if (have(/^bucket$/) && !have('water_bucket')) await act('bucket', { fluid: 'water', radius: 32 })
  let blocked = false
  let climbing = false
  let searchedMelons = false
  for (let i = 0; i < 4 && gameClock.now() < deadline && (foodShort() > 0 || wantWool()); i++) {
    await sense()
    if (sit.night && sit.foes > 0) return
    if (nightWork()) break
    await nightGuard()
    await recoverGuard()
    if (died) return
    if (gameClock.now() >= deadline) break
    const o = await act('observe', { radius: 64 })
    const ents = (o.detail && o.detail.entities) || []
    const melons = (Array.isArray(o.detail?.blocks) ? o.detail.blocks : []).some(b => b.name === 'melon')
    if (foodShort() > 0 && (melons || (!searchedMelons && /jungle/.test(state.biome || '')))) {
      searchedMelons = true
      await act('mine', { block: 'melon', count: Math.min(4, Math.ceil(foodShort() / 1.5)),
        radius: 64, timeoutSeconds: 30 })
      if (died) return
      if (!foodShort() && !wantWool()) break
    }
    // Visible water alone is no attacker. Actual drowning/hostiles remain handled by act and the body's reflexes.
    const myY = y()
    const foodMemo = foodRun['_w34'] || (foodRun['_w34'] = { badPrey: new Map(), lastWalk: null })
    const badPrey = foodMemo.badPrey
    const preyKey = p => p && Number.isFinite(p.x) && Number.isFinite(p.z) ? `${Math.round(p.x / 16)},${Math.round(p.z / 16)}` : ''
    const nowMs = gameClock.now()
    const animals = ents.filter(e => /^(cow|pig|sheep|chicken|rabbit|mooshroom)$/.test(String(e.name || '').toLowerCase()) &&
      !(e.pos && Math.abs(e.pos.y - myY) > 6) &&
      !(e.pos && (badPrey.get(preyKey(e.pos)) || 0) > nowMs))
    const woolFor = !entrySupplies() && have(/_bed$/) + Math.floor(woolMax() / 3) < Math.max(2, wantBeds)
    const foodFull = !foodShort()
    const prey = (woolFor && animals.find(e => /^sheep$/i.test(e.name))) || (foodFull ? null : animals[0])
    if (prey) {
      const kind = String(prey.name).toLowerCase()
      // Ночью по решению графа можно взять еду рядом. Дальнюю погоню не начинаем.
      const localHunt = sit.night && state.playPolicy?.mode === 'speedrun' && !have(FOOD) && !have(RAW) &&
        !sit.inWater && !sit.foes && prey.dist <= 8 && !foodFull
      if (sit.night && !localHunt) break
      if ((prey.dist ?? 0) > 20 && prey.pos) {
        const pk = preyKey(prey.pos)
        let gr = null
        try {
          gr = await act('goto', { x: prey.pos.x, z: prey.pos.z, range: 8, timeoutSeconds: 45, surface: 'strict' })
        } catch (err) {
          if (pk) badPrey.set(pk, gameClock.now() + 300000)
          throw err
        }
        if (pk && gr && (gr.status !== 'done' || gr.code === 'TACTICAL')) badPrey.set(pk, gameClock.now() + 300000)
      }
      for (let k = 0; k < 4 && gameClock.now() < deadline && (foodShort() > 0 || (kind === 'sheep' && wantWool())) && !died; k++) {
        await sense()
        const starving = (typeof weakAndHungry === 'function' && weakAndHungry()) || (!have(FOOD) && !have(RAW) && (state.health ?? 20) < 12)
        // W26 (w25-l3-fullrun slot-3@22m): if chasing distant prey dropped us into a dark cave (!sit.surface),
        // stop surface hunting instead of calling fight { target: "pig" } underground and pulling cave zombies.
        if (!sit.surface || ((sit.night || sit.dusk) && !localHunt) || (sit.foes ?? 0) > 0 || ((state.health ?? 20) < 12 && !starving)) break
        const passivePrey = /^(cow|pig|sheep|chicken|rabbit|mooshroom)$/.test(kind)
        const hunt = () => act('fight', { target: kind, timeoutSeconds: localHunt ? 8 : 40,
          retreatAtHealth: localHunt ? 8 : passivePrey && !((sit.foes ?? 0) > 0) ? 0 : (starving ? 2 : 8),
          purpose: kind === 'sheep' && wantWool() && !foodShort() ? 'resource' : 'food',
          ...(kind === 'sheep' && wantWool() && !foodShort() ? { resourceGoal: { item: 'wool', count: have(/_wool$/) + wantBeds * 3 - woolMax() } } : {}) })
        const f = localHunt ? await duringNightTrip(hunt) : await hunt()
        if (f.detail?.stopped) return
        if (localHunt || f.status !== 'done' || (state.health ?? 20) < 10) break
      }
      await refresh()
      if (have(RAW) >= 1 && ((state.health ?? 20) < 14 || (state.food ?? 20) < 14)) {
        await cook()
        if ((have(FOOD) || (have(RAW) && (state.food ?? 20) <= 4)) && (state.food ?? 20) < 20) await act('eat')
      }
    } else {
      // ND_OW_PREP_NEAR=1: портал горит — звери только в поле зрения у портала, без ходов по 64 бл. (owC1-03: после литья на 21-й мин
      // сборы еды увели на 400 бл. от портала, сумерки, ночь — в Ад не вошёл до 40-й мин). Вход — по READY.nether с ценой голода.
      // Пустая охота засчитывается этапом food (foodHuntEmpty) — READY.nether её видит.
      // W12-2a (Slot 1 +83m..+120m): при голоде/низком хп без еды (starvingNow) НЕ прерывать поиск — уходить на 48–64 бл. вглубь суши!
      const starvingNow = (typeof weakAndHungry === 'function' && weakAndHungry()) ||
        (!have(FOOD) && !have(RAW) && ((state.health ?? 20) < 12 || (state.food ?? 20) < 12))
      if (typeof process !== 'undefined' && process.env.ND_OW_PREP_NEAR === '1' && typeof known !== 'undefined' && known.portal && dim() === 'overworld' && !starvingNow) break
      // ND_OW_FOOD_VISIBLE=1: до набора портала (ведро и огниво) — только видимые звери, без ходов по 64 бл. за едой при сытости ≥ 8;
      // W18 (slot-4): при готовом наборе (ведро+огниво) и уже имеющейся еде (>=3 порций, сытость >=12) тоже не уходить на 4×64 бл. до воды/портала!
      if (process.env.ND_OW_FOOD_VISIBLE === '1' && !known.portal && dim() === 'overworld' && (state.food ?? 20) >= 8 && !weakAndHungry() &&
          (!(have(/bucket$/) && have(/^(flint_and_steel|fire_charge)$/)) || ((state.food ?? 20) >= 12 && netherFoodHave() >= 3))) {
        // W123/s8: при пустом рюкзаке сытость на старте не заменяет запас в Аду.
        // Уже на поверхности днём используем бюджет поиска. После последнего обзора идти незачем.
        const search = state.playPolicy?.mode === 'speedrun' && sit.surface && !sit.night && !sit.dusk &&
          !sit.inWater && !sit.foes && !have(FOOD) && !have(RAW) && !have('hay_block') && have('wheat') < 3 &&
          foodSpentMs < FOOD_CAP_MS && i < 3
        if (!search) break
      }
      if (!(await toSurface(4, deadline))) break
      const y0 = y()
      // W34 (w33-l3-fullrun slot-3@77.3m WATCHDOG:food): persist last walkAway origin across TACTICAL-interrupted
      // foodRun calls so jumping into the same lake -> refuge(shore) -> same spot rotates +90° inland instead of looping 45m!
      const prevWalk = foodMemo.lastWalk
      const sameSpot = !!(prevWalk && state.pos && (gameClock.now() - prevWalk.at) < 300000 &&
        Math.hypot(state.pos.x - prevWalk.x, state.pos.z - prevWalk.z) < 16)
      const turnAngle = (blocked || climbing || sameSpot) ? Math.PI / 2 : 0
      if (state.pos) foodMemo.lastWalk = { x: state.pos.x, z: state.pos.z, at: gameClock.now() }
      const w = await walkAway(64, turnAngle)
      blocked = !(w && w.status === 'done')
      if (!blocked && state.pos && prevWalk && Math.hypot(state.pos.x - prevWalk.x, state.pos.z - prevWalk.z) >= 24) {
        foodMemo.lastWalk = null
      }
      if (blocked && starvingNow && !died && gameClock.now() < deadline) {
        const w2 = await walkAway(48, Math.PI)
        blocked = !(w2 && w2.status === 'done')
      }
      climbing = y() - y0 >= 12 || (y() > 100 && y() >= y0)
    }
    // W135/s13: сначала приготовим добытое мясо. Иначе последняя древесина
    // уходит на верстак и кровать, а у печи уже нет топлива.
    if (!have(RAW) || have(FOOD)) await makeBed()
  }
  await cook()
  await makeBed()
}
async function quickHunt () {
  await sense()
  if (!sit.surface || sit.night || (state.health ?? 20) < 10) return
  const until = gameClock.now() + 60000
  setHunting(true)
  try {
    for (let k = 0; k < 3 && gameClock.now() < until && !died; k++) {
      await sense()
      if (sit.night || sit.dusk || (sit.foes ?? 0) > 0 || (state.health ?? 20) < 12) break
      const o = await act('observe', { radius: 32 })
      const ents = (o.detail && o.detail.entities) || []
      const prey = ents.filter(e => /^(cow|pig|sheep|chicken|rabbit|mooshroom)$/.test(String(e.name || '').toLowerCase()) &&
        (e.dist ?? 99) <= 24 && !(e.pos && Math.abs(e.pos.y - y()) > 4)).sort((a, b) => (a.dist ?? 99) - (b.dist ?? 99))[0]
      if (!prey) break
      const left = Math.ceil((until - gameClock.now()) / 1000)
      if (left <= 0) break
      const f = await act('fight', { target: String(prey.name).toLowerCase(), timeoutSeconds: Math.min(25, left), retreatAtHealth: 8, purpose: 'food' })
      if (f.detail?.stopped) return
      if (f.status !== 'done') break
    }
  } finally { setHunting(false) }
  await refresh()
  // Попутная охота не должна запускать отдельный поход за деревом на печь до первой кирки.
  if (have(RAW) && (have('furnace') || have(COBBLE) >= 8 || have(/_pickaxe$/))) await cook()
}

async function makeBed () {
  if (have(/_bed$/) >= Math.max(2, wantBeds)) return
  const maxSingleWool = () => Math.max(0, ...Object.entries(state.inventory || {}).filter(([k]) => /_wool$/.test(k)).map(([, v]) => Number(v)))
  if (maxSingleWool() < 3 && have('string') >= 4) {
    const canCraftWool = Math.min(Math.max(0, 3 - have('white_wool')), Math.floor(have('string') / 4))
    if (canCraftWool > 0) {
      await craft('white_wool', canCraftWool)
      await refresh()
    }
  }
  if (have(/_wool$/) < 3) return
  await unclutter()
  const inv = state.inventory || {}
  let wool: any = Object.entries(inv).filter(([k]) => /_wool$/.test(k)).sort((a: any, b: any) => b[1] - a[1])[0]
  if ((!wool || wool[1] < 3) && have(/_wool$/) >= 3 &&
    have('white_dye') + have('bone_meal') + have('bone') * 3 >= 3 - have('white_wool')) {
    const need = 3 - have('white_wool')
    for (let i = 0; i < 3 && have('white_dye') < need; i++) {
      const before = have('white_dye')
      const meal = Math.max(0, need - before)
      if (have('bone_meal') < meal) await craft('bone_meal', Math.ceil((meal - have('bone_meal')) / 3) * 3)
      if (have('white_dye') < need) await craft('white_dye', need - have('white_dye'))
      if (have('white_dye') <= before) break
    }
    for (let i = 0; i < 3 && have('white_wool') < 3 && have('white_dye'); i++) {
      const before = have('white_wool')
      await craft('white_wool', Math.min(3 - before, have('white_dye')))
      if (have('white_wool') <= before) break
    }
    wool = Object.entries(state.inventory || {}).filter(([k]) => /_wool$/.test(k)).sort((a: any, b: any) => b[1] - a[1])[0]
  }
  if (!wool || wool[1] < 3) return
  const sameMax = () => Math.max(0, ...Object.entries(state.inventory || {}).filter(([k]) => /_planks$/.test(k)).map(([, v]) => Number(v)))
  const tableNeed = have('crafting_table') ? 0 : 4
  if (sameMax() < 3 + tableNeed) { const p = planksFor(); if (p) await craft(p, have(p) >= 3 + tableNeed ? 0 : 4 * Math.ceil((3 + tableNeed - have(p)) / 4)) }
  await refresh()
  await craft(wool[0].replace(/_wool$/, '_bed'))
  if (!have(/_bed$/) && sameMax() < 3) { const p = planksFor(); if (p) { await craft(p, 4); await craft(wool[0].replace(/_wool$/, '_bed')) } }
}

async function cook ({ reserveHunger = Infinity } = {}) {
  await refresh()
  const raw = () => Object.keys(state.inventory || {}).filter(k => RAW.test(k) && have(k) > 0)
  const cooked = r => r === 'potato' ? 'baked_potato' : `cooked_${r}`
  const needed = r => r === 'chicken' || !Number.isFinite(reserveHunger) ? have(r) :
    Math.min(have(r), Math.max(0, Math.ceil((reserveHunger - routeCookedHunger()) / ROUTE_COOKED_HUNGER[cooked(r)])))
  const complete = () => raw().every(r => needed(r) === 0)
  const batch = async () => {
    for (const r of raw()) {
      const max = needed(r)
      if (max > 0) {
        const beforeRaw = have(r)
        await smeltAll(r, cooked(r), { max })
        await refresh()
        // W18 (w17c-l2-ow slot-3): if smelting made no progress and we have neither furnace nor 8 cobble,
        // stop repeating doomed smelt calls for every remaining raw meat type before mining 8 stone.
        if (have(r) >= beforeRaw && !have('furnace') && have(COBBLE) < 8) break
      }
    }
  }
  if (!raw().length) return
  // W127/s24: три хлеба и два яблока скрывали нехватку запаса. На безопасной остановке
  // дозированная готовка ограничена запасом сытости, без заданного запаса сохраняем прежний лимит.
  const sNow = typeof sit !== 'undefined' ? sit : null
  const inNether = typeof dim === 'function' && dim() === 'the_nether'
  const cookedNow = typeof FOOD !== 'undefined' && typeof have === 'function' ? have(FOOD) : 0
  const dangerCook = !!(sNow?.onFire || sNow?.inLava || (sNow?.foes ?? 0) > 0 || ((state.tactics?.threatLevel ?? 0) >= 1 && !hungerOnlyCook()))
  const netherUnsafeCook = inNether && ((!Number.isFinite(reserveHunger) && cookedNow >= 4) ||
    (state.health ?? 20) < 12 || (sNow?.work && sNow.work.sealed === false))
  if (dangerCook || netherUnsafeCook) {
    log('жарка: опасно или в Аду уже есть готовая еда — откладываю smelt')
    return
  }
  await batch()
  await refresh()
  if (complete() || have('furnace') || have(COBBLE) >= 8) { if (complete()) await furnaceBack(); return }
  // Без настоящего топлива новая печь не поможет: камень на неё не копать.
  // (s8-r2-8: quickHunt у портала → cook → mine stone 8 за 34 с, жарить всё равно нечем).
  if (!have(/^(coal|charcoal)$/) && !have('lava_bucket') && !have(/^(?!crimson_|warped_).*_(log|planks)$/)) { log('жарить нечем: топлива нет — печь не копаю'); return }
  if (typeof sense === 'function') await sense()
  const s = typeof sit !== 'undefined' ? sit : null
  if (s?.night || s?.dusk || (s?.foes ?? 0) > 0 || (state.health ?? 20) < 12) {
    log('жарка: сейчас опасно копать камень на печь (ночь/враги/хп) — откладываю')
    return
  }
  await act('mine', { block: 'stone', count: 8, radius: 32, dry: true, timeoutSeconds: 120 })
  if (have(COBBLE) < 8) await act('dig_down', { mode: 'stairs', depth: 6, torchEvery: 0, timeoutSeconds: 120 })
  await batch()
  await refresh()
  if (complete()) await furnaceBack()
}
async function furnaceBack () {
  if (!OW_DEEP || known.portal || have('furnace') || dim() !== 'overworld') return
  await refresh()
  if (have('furnace') || !have(/_pickaxe$/)) return
  await act('mine', { block: 'furnace', count: 1, radius: 6, timeoutSeconds: 20 })
}

export { foodRun, quickHunt, makeBed, cook, furnaceBack }

'use strict'
// Еда: охота, кровать, готовка, печь на обратном пути.
import { OW_DEEP } from './flags'
import { state, sit, died, known, dangerZone, stairEntrance, foodSpentMs, huntWool, wantBeds, setHunting } from './state'
import { log } from './log'
import { have, y, dim, LOGS, COBBLE, RAW, FOOD, netherFoodHave, planksFor, hungerOnlyCook } from './queries'
import { sense, refresh } from './observe'
import { weakAndHungry, netherFoodNeed, nightWork, FOOD_CAP_MS, entrySupplies, foodShort } from './stages/table'
import { act, duringNightTrip } from './act'
import { awayFromWater } from './danger'
import { nightGuard, recoverGuard } from './guards'
import { walkAway } from './travel'
import { craft, unclutter, smeltAll, ensurePick, eatTo } from './kit'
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
  // W155 (#5): carries food but satiety < 18 -> eat to regen threshold (18) before descending/fighting
  // when foodRun would otherwise return early (!foodShort).
  if (!foodShort() && !wantWool() && !died && (state.food ?? 20) < 18 && (have(FOOD) || have(RAW))) {
    log(`еда: сытость ${Math.round(state.food ?? 0)} < 18 при запасе еды — ем до регена перед спуском и боем`)
    await eatTo(18)
    await refresh()
  }
  if (!foodShort() && !wantWool()) return
  await sense()
  // W35 (w34-l3-fullrun slot-4@120.9m) + W173 (w172-l3 s3@95.6m: hp=12 inside sealed night box after returning
  // from Nether broke out into food stage at night -> Skeleton death): after returning from Nether at night with
  // wounded HP (<=14), do not break out into dark caves/surface hunting for food straight into night Skeletons.
  if (typeof known !== 'undefined' && known.portal && typeof dim === 'function' && dim() === 'overworld' && sit.night && (state.health ?? 20) <= 14) {
    log(`еда: возврат из Ада ночью при хп ${Math.round(state.health ?? 0)} — в темноту за едой не выхожу`)
    return 'night-deferred'
  }
  // W176 (w175-l3 s4@15..16.3m: hp=2 in dark cave at night -> foodRun tried to climb out via 75-bl. walk -> DIED):
  // never leave an underground cave into dark night mobs at critical HP (<=4)!
  if (typeof dim === 'function' && dim() === 'overworld' && !sit.surface && sit.night && (state.health ?? 20) <= 4) {
    log(`еда: под землёй ночью при критическом хп ${Math.round(state.health ?? 0)} — в пещеру за едой не выхожу`)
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
  // W153 (P3, расширить 121-127 heal-before-risk на подземный NO_FOOD): подъём к поверхности (toSurface)
  // из пещеры — сам риск (падение/тьма/мобы), а реген 1.21.11 только при сытости ≥18. Если низко/голодно
  // и есть чем отхилиться (сырое мясо + печь/камень/кирка → cook, готовая еда → eat до ≥18) — отхилиться
  // до подъёма; нечего — подъём и есть единственная еда, идём как раньше.
  if (!sit.surface && !died && ((state.health ?? 20) <= 14 || (state.food ?? 20) < 12)) {
    if (have(RAW) && (have('furnace') || have(COBBLE) >= 8 || have(/_pickaxe$/))) { await cook(); await refresh() }
    if (have(FOOD) && (state.food ?? 20) < 18) { await act('eat'); await refresh() }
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
    // W171 (w170-l3-fullrun s1@83m: hp=2, food=16, threatLevel=3 skeleton -> foodRun launched 64-bl. open goto -> DIED):
    // at critical HP (<=4) under active tactical threat (threatLevel>=2 or live foes), NEVER march across open terrain
    // hunting for food — defer so shelter/recovery handles the threat first!
    // When calm (foes=0, threatLevel<2) and NOT starving (food>=6), cap walkAway to a single cautious 16-bl. step
    // (preserving W12-2a 64-bl. relocation when genuinely starving at food<6 on a calm day).
    const isOw = typeof dim === 'function' ? dim() === 'overworld' : (state.dimension || 'overworld') === 'overworld'
    const critHp = isOw && (state.health ?? 20) <= 4
    const critHpNotStarving = critHp && (state.food ?? 20) >= 6
    if (critHp && ((sit.foes ?? 0) > 0 || (state.tactics?.threatLevel ?? 0) >= 2)) {
      log(`еда: критически мало хп (${Math.round(state.health ?? 0)}) при угрозе (${state.tactics?.threatLevel ?? 0}, врагов ${sit.foes ?? 0}) — в открытый марш за едой не иду`)
      return 'low-hp-threat'
    }
    const ents = (o.detail && o.detail.entities) || []
    const seenBlocks = Array.isArray(o.detail?.blocks) ? o.detail.blocks : []
    const melons = seenBlocks.some(b => b.name === 'melon')
    if (foodShort() > 0 && (melons || (!searchedMelons && /jungle/.test(state.biome || '')))) {
      searchedMelons = true
      await act('mine', { block: 'melon', count: Math.min(4, Math.ceil(foodShort() / 1.5)),
        radius: 64, timeoutSeconds: 30 })
      if (died) return
      if (!foodShort() && !wantWool()) break
    }
    // W188 (w187-l3 s3@104..110m WATCHDOG at hp=1, food=0): also harvest visible surface crops/berries/hay
    // when starving on the surface instead of only checking melon + animals!
    const forageBlock = seenBlocks.find(b => b && /^(hay_block|wheat|sweet_berry_bush|carrots|potatoes)$/.test(String(b.name || '')))
    if (foodShort() > 0 && forageBlock && sit.surface && !sit.night && !died) {
      await act('mine', { block: forageBlock.name, count: forageBlock.name === 'hay_block' ? 2 : 6, radius: 64, dry: true, timeoutSeconds: 30 })
      if (died) return
      if (typeof refresh === 'function') await refresh()
      if (have('hay_block') > 0 && typeof craft === 'function') { await craft('wheat', have('hay_block') * 9); if (typeof refresh === 'function') await refresh() }
      if (have('wheat') >= 3 && typeof craft === 'function') { await craft('bread', Math.floor(have('wheat') / 3)); if (typeof refresh === 'function') await refresh() }
      if (have(FOOD) && (state.food ?? 20) < 18) { await act('eat'); if (typeof refresh === 'function') await refresh() }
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
      foodMemo.emptyWalks = 0
      const kind = String(prey.name).toLowerCase()
      // Ночью по решению графа можно взять еду рядом. Дальнюю погоню не начинаем.
      // W166 (w165 s1@18m): armed healthy speedrunner on calm night surface can take prey up to 20 bl.
      const nightReach = sit.surface && (state.health ?? 20) >= 16 && have(/_(sword|axe)$/) > 0 ? 20 : 8
      const localHunt = sit.night && state.playPolicy?.mode === 'speedrun' && !have(FOOD) && !have(RAW) &&
        !sit.inWater && !sit.foes && prey.dist <= nightReach && !foodFull
      if (sit.night && !localHunt) break
      if (critHpNotStarving && (prey.dist ?? 0) > 16) break
      if ((prey.dist ?? 0) > 20 && prey.pos) {
        const pk = preyKey(prey.pos)
        const drownedNear = ents.some(e => /^drowned$/i.test(String(e.name || '')) && e.pos &&
          Math.hypot(e.pos.x - prey.pos.x, e.pos.z - prey.pos.z) <= 8)
        if (drownedNear) {
          if (pk) badPrey.set(pk, gameClock.now() + 300000)
          log(`еда: дичь ${kind} у утопленника — рискованный переход не иду`)
          continue
        }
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
      // W175 (w174-l3 s2@125.5m: hp=1, food=17 after killing pig for porkchop -> did not eat raw because food>4,
      // then stalled in rest()/cook() -> killed by Phantom): at critical 1-shot HP (<=4) below regen threshold
      // (food<18) with safe raw food and no cooked food, eat immediately so natural regen starts right away!
      const safeRawAfterHunt = have(/^(beef|porkchop|mutton|rabbit|cod|salmon|carrot|potato|melon_slice|sweet_berries|glow_berries|apple|bread|dried_kelp)$/) > 0
      if (!died && (state.health ?? 20) <= 4 && (state.food ?? 20) < 18 && !have(FOOD) && safeRawAfterHunt) {
        await act('eat')
        await refresh()
      }
      if (have(RAW) >= 1 && ((state.health ?? 20) < 14 || (state.food ?? 20) < 14)) {
        await cook()
        const safeRawStill = have(/^(beef|porkchop|mutton|rabbit|cod|salmon|carrot|potato|melon_slice|sweet_berries|glow_berries|apple|bread|dried_kelp)$/) > 0
        if ((have(FOOD) || (have(RAW) && (state.food ?? 20) <= 4) || (safeRawStill && (state.health ?? 20) <= 12 && (state.food ?? 20) < 18)) && (state.food ?? 20) < 20) await act('eat')
      }
    } else {
      // ND_OW_PREP_NEAR=1: портал горит — звери только в поле зрения у портала, без ходов по 64 бл. (owC1-03: после литья на 21-й мин
      // сборы еды увели на 400 бл. от портала, сумерки, ночь — в Ад не вошёл до 40-й мин). Вход — по READY.nether с ценой голода.
      // Пустая охота засчитывается этапом food (foodHuntEmpty) — READY.nether её видит.
      // W12-2a (Slot 1 +83m..+120m): при голоде/низком хп без еды (starvingNow) НЕ прерывать поиск — уходить на 48–64 бл. вглубь суши!
      // W166 (w165 s1@18m): near a lit portal with 0 food items and hunger <= 14 (e.g. food=12), do NOT immediately
      // break on ND_OW_PREP_NEAR after 1 empty observe -> enter Nether with 0 food -> instant ReturnHomeForSupply!
      // Allow up to 2 bounded 48-bl. daytime walks (or 1 safe 48-bl. calm-night walk when armed & hp >= 16).
      const starvingNow = (typeof weakAndHungry === 'function' && weakAndHungry()) ||
        (!have(FOOD) && !have(RAW) && ((state.health ?? 20) < 12 || (state.food ?? 20) < 12))
      const noFoodInBag = !have(FOOD) && !have(RAW) && !have('hay_block') && have('wheat') < 3
      // W202 (w201-l3/s2 CraftPortalKit 8m -> marched 900 bl. to (-803,63,-447) in FindFood):
      // when full portal kit (water_bucket + lighter) is already ready and we are not critically starving (food>=8, hp>=10),
      // cap consecutive empty FindFood surface marches to 3 so the graph pivots to DeepLavaPortal instead of drifting 900 bl.!
      const portalKitReadyFood = !(typeof known === 'object' && known && known.portal) &&
        (typeof dim !== 'function' || dim() === 'overworld') &&
        have('water_bucket') > 0 && (have('flint_and_steel') > 0 || have('fire_charge') > 0)
      if (!noFoodInBag) foodMemo.emptyWalks = 0
      if (portalKitReadyFood && (state.food ?? 20) >= 8 && (state.health ?? 20) >= 10 && (foodMemo.emptyWalks || 0) >= 3) {
        log(`еда: набор портала готов, ${foodMemo.emptyWalks} пустых переходов за дичью — не ухожу далеко, отдаю ход литью портала`)
        break
      }
      const calmNightScan = !sit.night || (!sit.foes && (state.health ?? 20) >= 16 && have(/_(sword|axe)$/) > 0 && i < 1)
      const emptyBagNearPortal = state.playPolicy?.mode === 'speedrun' && sit.surface && !sit.inWater && !sit.foes &&
        noFoodInBag && (state.food ?? 20) <= 14 && calmNightScan && i < 2
      if (typeof process !== 'undefined' && process.env.ND_OW_PREP_NEAR === '1' && typeof known !== 'undefined' && known.portal && dim() === 'overworld' && !starvingNow && !emptyBagNearPortal) break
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
      if (critHpNotStarving && ((state.food ?? 20) >= 18 || i >= 1)) break
      const y0 = y()
      // W34 (w33-l3-fullrun slot-3@77.3m WATCHDOG:food): persist last walkAway origin across TACTICAL-interrupted
      // foodRun calls so jumping into the same lake -> refuge(shore) -> same spot rotates +90° inland instead of looping 45m!
      // W188 (w187-l3 s3@104..109m ocean-island trap): increment sameSpotCount so turnAngle sweeps all 4 quadrants
      // (instead of staying stuck at fixed pi/2), and after >=2 ocean-shore stalls while starving, head inland via awayFromWater!
      const prevWalk = foodMemo.lastWalk
      const sameSpot = !!(prevWalk && state.pos && (gameClock.now() - prevWalk.at) < 300000 &&
        Math.hypot(state.pos.x - prevWalk.x, state.pos.z - prevWalk.z) < 16)
      foodMemo.sameSpotCount = sameSpot ? ((foodMemo.sameSpotCount || 0) + 1) : 0
      const turnAngle = sameSpot ? (((foodMemo.sameSpotCount - 1) % 4) + 1) * (Math.PI / 2) : ((blocked || climbing) ? Math.PI / 2 : 0)
      if (state.pos) foodMemo.lastWalk = { x: state.pos.x, z: state.pos.z, at: gameClock.now() }
      const walkDist = critHpNotStarving ? 16 : (emptyBagNearPortal && !starvingNow ? 48 : 64)
      let w = null
      if (sameSpot && foodMemo.sameSpotCount >= 2 && starvingNow && sit.surface && !sit.night && !sit.inWater && (sit.foes ?? 0) === 0) {
        if (typeof awayFromWater === 'function') {
          log(`еда: застрял у воды на поверхности (${foodMemo.sameSpotCount}-й заход) — ухожу вглубь суши (awayFromWater)`)
          w = await awayFromWater(48, true)
        }
        if (!w && !died) {
          w = await act('explore', { block: 'hay_block,wheat,sweet_berry_bush,melon', radius: 64, stepDistance: 48, surface: true, dry: true, timeoutSeconds: 45 })
        }
      }
      if (!w && !died) w = await walkAway(walkDist, turnAngle)
      foodMemo.emptyWalks = (foodMemo.emptyWalks || 0) + 1
      const wTactical = !!(w && (w.status === 'interrupted' || w.code === 'TACTICAL'))
      if (typeof sense === 'function') await sense()
      // W172 (w171-l3 s1@66..67.3m: walkAway(64) dove into water and was TACTICAL-interrupted -> immediately launched
      // walkAway(48, Math.PI) while underwater -> 72s NO_PATH thrash -> drowned at (-40,60,-105)):
      // never chain a 2nd blind walkAway when already in water or interrupted by TACTICAL!
      if (died || sit.inWater || wTactical) break
      blocked = !(w && w.status === 'done')
      if (!blocked && state.pos && prevWalk && Math.hypot(state.pos.x - prevWalk.x, state.pos.z - prevWalk.z) >= 24) {
        foodMemo.lastWalk = null
        foodMemo.sameSpotCount = 0
      }
      if (blocked && starvingNow && !critHpNotStarving && !died && !sit.inWater && gameClock.now() < deadline) {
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

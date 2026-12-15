import { amount, knows, unknown, type Dimension, type Effect, type WorldState } from './world-state'
import { StrategyRegistry, type Strategy } from './strategy'
import { applyCosts, type CostModel } from './cost-model'
import { barterPlan, DEFAULT_TIMING, expectedIngots, KNOWN_SITE_GOLD, meanPerIngot, perIngot, SITE_SURVEY_SECONDS, siteTravelSeconds, type BarterDecision, type BarterState } from './barter-model'
import { carriedBread } from '../campaign/bread'
import { WOOD_AND_PLANKS, WOOD_FOR_PLANKS } from '../campaign/wood'
import { netherHomeProgress } from '../campaign/nether-progress'
import { CAST_SECONDS, deepLavaPrice, lavaSearchSeconds, poolApproachSeconds } from '../campaign/deep-lava'
import { endPrepOffers } from '../campaign/end-prep'
import { foodMeal, foodUnits, foodPoints } from '../play-policy'
import { pickCraftable, hasWoodForNetherPick, foodReturnMissing, foodReturnNeeded, deepFoodAscentSeconds } from '../campaign/nether-supply'

export interface SpeedrunOptions {
  eyes?: number; beds?: number; iron?: number; structureBudgetMs?: number; costs?: CostModel[]
  /** Blind structure scouting budget (ScoutStructures; MineIron waits for it); visible structures keep structureBudgetMs. */
  scoutBudgetMs?: number
  portalBuckets?: 1 | 2
  endPrepPrice?: boolean
  /** Blind staircase-to-lava alternative; campaign ND_OW_DEEP_LAVA=1, default OFF. */
  deepLava?: boolean
  /** Barter economy: gold as a resource (AcquireGold), next bastion, partial barter effects.
   *  Off by default, нужна ферма: the campaign enables it with ND_GRAPH_ECONOMY=1 once S1 wires the skills bastionGold/bastionMove.
   *  Simulator (sim-explore, 1000 worlds, telemetry-calibrated): win from Nether entry 7.4 % → 37.4 % (log 06.10 20:15, research/claude-1006/s3-strategist-log.md). */
  economy?: boolean
  /** KillDragon as a fork of fighting styles (placeholder until S5 measures them at 750 TPS); off by default. */
  dragonVariants?: boolean
}
/** Blocks per game second over terrain, the same constant as src/route.ts. */
const SPEED = 2.5
/** Ingots in the walls of one housing bastion (17 gold blocks), barter-piglins.md 4.2; used while the copy gives none. */
export const BASTION_GOLD = KNOWN_SITE_GOLD
const TARGETS: Record<string, [string, Dimension]> = {
  VillageIron: ['village', 'overworld'], ShipwreckIron: ['shipwreck', 'overworld'], TreasureIron: ['treasure', 'overworld'],
  RuinedPortal: ['ruined_portal', 'overworld'], LavaPoolPortal: ['lava', 'overworld'], FindStronghold: ['stronghold', 'overworld'],
  BastionBarter: ['bastion', 'the_nether'], AcquireGold: ['bastion', 'the_nether'], AcquireFireResistance: ['bastion', 'the_nether'],
  GetBlazeRods: ['fortress', 'the_nether'], ReturnHomeForSupply: ['nether_portal', 'the_nether']
}
const SURFACE_EXPOSED = new Set(['AcquireWood', 'FindFood', 'ScoutStructures', 'VillageIron', 'ShipwreckIron', 'TreasureIron', 'ScoutLava', 'LavaPoolPortal', 'RuinedPortal', 'FindStronghold'])
const HUNGER_SENSITIVE = new Set(['MineIron', 'LavaPoolPortal', 'BastionBarter', 'GetBlazeRods'])
// W80–110 L3, живые попытки от 5 с: средняя потеря ударов и сытости с учётом съеденной еды.
const NETHER_USE: Record<string, [swings: number, nutrition: number]> = {
  FindBastions: [74, 1], BastionBarter: [84, 1], FindFortress: [36, 1], GetBlazeRods: [69, 3], HuntEndermen: [12, 1]
}
function stateTod(s: WorldState): number | null {
  if (typeof s.tod === 'number' && Number.isFinite(s.tod)) return s.tod
  const f = s.facts.tod
  return f?.status === 'known' && Number.isFinite(Number(f.value)) ? Number(f.value) : null
}
/** Ночь по увиденному факту или по времени суток (ночь = 11840..23459, как duskExposureRisk). */
function isNightState(s: WorldState): boolean {
  const nf = s.facts.night
  if (nf?.status === 'known' && nf.value === true) return true
  const tod = stateTod(s)
  return tod !== null && tod >= 11840 && tod <= 23459
}
function targetPos(s: WorldState, id: string): { x: number; y: number; z: number } | null {
  const target = TARGETS[id]
  const at = target && s.facts[`${target[0]}_position`]
  if (!target || !at || s.dimension !== target[1] || at.status !== 'known' || !at.value || typeof at.value !== 'object') return null
  return at.value
}
/** Projected dusk/night surface exposure surcharge when timeOfDay is known (0 when tod unknown). */
function duskExposureRisk(s: WorldState, id: string, stepTicks: number): number {
  if (s.dimension !== 'overworld' || !SURFACE_EXPOSED.has(id)) return 0
  // A walk between two deep cave positions does not expose the player to the surface night.
  if (id === 'LavaPoolPortal' && deepSurfaceAscentTicks(s) && (targetPos(s, id)?.y ?? Infinity) < 10) return 0
  const tod = stateTod(s)
  if (tod === null) return 0
  // До похода в Ад час выхода к крепости неизвестен. Иначе граф тратит кирку ради «рассвета» через час.
  if (id === 'FindStronghold' && s.facts.entered_nether?.source === 'inferred') {
    return Math.min(0.15, (stepTicks / 1200) * 0.03) * (23460 - 11840) / 24000
  }
  const endTod = (tod + Math.round(Math.max(0, stepTicks))) % 24000
  const inNight = (t: number) => t >= 11840 && t <= 23459
  if (!inNight(tod) && !inNight(endTod)) return 0
  const exposedTicks = inNight(tod) ? Math.min(stepTicks, Math.max(0, 23460 - tod)) : Math.max(0, endTod - 11840)
  return Math.min(0.15, (exposedTicks / 1200) * 0.03)
}
/** Hunger/no-food surcharge on risky mining & combat steps when bot cannot regenerate HP. */
function hungerExposureRisk(s: WorldState, id: string): number {
  if (!HUNGER_SENSITIVE.has(id)) return 0
  return s.hunger <= 12 && amount(s, 'food') < 1 ? 0.015 : 0
}
/** Realistic surface ascent ticks when deep underground (y < 10, e.g. DeepLavaPortal at y=-54) to hunt surface animals. */
function deepSurfaceAscentTicks(s: WorldState): number {
  if (s.dimension !== 'overworld' || !s.position || s.position.y >= 10) return 0
  return deepFoodAscentSeconds(s.position.y) * 20
}
/** Extra climb/cave/night exposure risk when ascending from deep underground to hunt on the surface. */
function deepSurfaceAscentRisk(s: WorldState): number {
  if (s.dimension !== 'overworld' || !s.position || s.position.y >= 10) return 0
  return Math.min(0.25, 0.08 + Math.max(0, 10 - s.position.y) * 0.0025)
}
/** Travel to the strategy's known target in the current dimension, in ticks. */
export function travelTicks(s: WorldState, id: string): number {
  const target = TARGETS[id]
  const at = target && s.facts[`${target[0]}_position`]
  if (!target || !at || s.dimension !== target[1] || !s.position || at.status !== 'known' || !at.value || typeof at.value !== 'object') return 0
  // Player's sprint modifier is +30%; at hunger <=6 the vanilla client cannot sprint.
  return Math.hypot(at.value.x - s.position.x, at.value.z - s.position.z) / SPEED * 20 * (s.hunger <= 6 ? 1.3 : 1)
}
/** A target believed with confidence c costs (1 − c) of a fresh search on top (map facts are 1, inferred ones less). */
function doubtTicks(s: WorldState, id: string, searchSeconds = 120): number {
  const fact = TARGETS[id] && s.facts[TARGETS[id][0]]
  return fact?.status === 'known' && fact.value === true ? (1 - fact.confidence) * searchSeconds * 20 : 0
}
const numberFact = (s: WorldState, name: string, fallback: number): number => {
  const value = s.facts[name]
  return value?.status === 'known' && Number.isFinite(Number(value.value)) ? Number(value.value) : fallback
}
const endermenPrice = (s: WorldState) => Math.max(1, numberFact(s, 'endermen_seconds_per_pearl', 900))
const barterGold = (s: WorldState) => Math.max(0, Math.floor(amount(s, 'gold') - numberFact(s, 'barter_armor_reserve', 0)))
/** Barter situation of the graph state: bastion gold from facts (copy of the world) or the housing-bastion default. */
export function barterSituation(s: WorldState, eyes: number): BarterState {
  const here = knows(s, 'bastion') && !knows(s, 'bastions_exhausted')
  const others = numberFact(s, 'bastions_left', 0)
  const target = s.facts.bastion_position
  const site = target?.status === 'known' && typeof target.value === 'object' ? target.value : null
  const survey = site && s.facts.bastion_gold_left?.status !== 'known' ? SITE_SURVEY_SECONDS : 0
  return { pearls: amount(s, 'pearls') + amount(s, 'eyes'), required: eyes, gold: barterGold(s),
    here: here ? { gold: Math.max(0, numberFact(s, 'bastion_gold_left', BASTION_GOLD)), travelSeconds: siteTravelSeconds(s.position, site) + survey } : null,
    next: others > 0 ? [{ gold: numberFact(s, 'next_bastion_gold', BASTION_GOLD), travelSeconds: numberFact(s, 'next_bastion_distance', 300) / SPEED }] : [],
    delivery: numberFact(s, 'barter_delivery', 0.85),
    trader: { setupSeconds: numberFact(s, 'barter_setup_seconds', DEFAULT_TIMING.switchSeconds) },
    timing: { mineSecondsPerIngot: numberFact(s, 'barter_mine_seconds', DEFAULT_TIMING.mineSecondsPerIngot),
      tradeSecondsPerIngot: numberFact(s, 'barter_trade_seconds', DEFAULT_TIMING.tradeSecondsPerIngot), switchSeconds: DEFAULT_TIMING.switchSeconds },
    endermenSecondsPerPearl: endermenPrice(s) }
}
const plans = new Map<string, BarterDecision>()
/** barterPlan memoized on the numbers it reads: the planner asks the same situation thousands of times. */
export function cachedBarterPlan(situation: BarterState): BarterDecision {
  const key = JSON.stringify(situation)
  let decision = plans.get(key)
  if (!decision) {
    if (plans.size > 20000) plans.clear()
    decision = barterPlan(situation)
    plans.set(key, decision)
  }
  return decision
}
const woodPlanks = (state: WorldState): number => Math.max(amount(state, 'wood'), Object.entries(state.inventory).reduce((total, [name, count]) =>
  total + (/_planks$/.test(name) ? count : WOOD_FOR_PLANKS.test(name) ? count * 4 : 0), 0))
function netherSupplyImproved(failed: WorldState, current: WorldState): boolean {
  const quantity = (state: WorldState, pattern: RegExp) => Object.entries(state.inventory)
    .reduce((total, [name, count]) => total + (pattern.test(name) ? count : 0), 0)
  const iron = (state: WorldState) => quantity(state, /^iron_ingot$/) +
    Math.floor(quantity(state, /^iron_nugget$/) / 9) + 9 * quantity(state, /^iron_block$/)
  const swings = (state: WorldState) => state.facts.nether_pick_swings?.status === 'known'
    ? Number(state.facts.nether_pick_swings.value) || 0 : 0
  const improved = (before: number, after: number, required: number) => before < required && Math.min(required, after) > before
  if (improved(woodPlanks(failed), woodPlanks(current), 8) ||
      improved(failed.inventory.crafting_table ?? 0, current.inventory.crafting_table ?? 0, 1) ||
      improved(swings(failed), swings(current), 260)) return true
  if (swings(failed) >= 260) return false
  return improved(failed.inventory.stick ?? 0, current.inventory.stick ?? 0, 2) ||
    improved(quantity(failed, /^(?:cobblestone|cobbled_deepslate|blackstone)$/), quantity(current, /^(?:cobblestone|cobbled_deepslate|blackstone)$/), 3) ||
    (iron(failed) < 3 && iron(current) >= 3)
}
function bastionSiteChanged(failed: WorldState, current: WorldState): boolean {
  const site = (state: WorldState): string | null => {
    const target = state.facts.bastion_position
    if (state.dimension !== 'the_nether' || target?.status !== 'known' || !target.value || typeof target.value !== 'object') return null
    const { x, z } = target.value
    return Number.isFinite(x) && Number.isFinite(z) ? `${x}:${z}` : null
  }
  const before = site(failed), after = site(current)
  if (before !== null && after !== null) return before !== after
  // Graph economy without positions: a site counter set by MoveToNextBastion/SearchNextBastion (absent counter = site 0).
  const counter = (state: WorldState) => state.facts.bastion_site?.status === 'known' ? Number(state.facts.bastion_site.value) : null
  return current.dimension === 'the_nether' && counter(current) !== null && counter(current) !== (counter(failed) ?? 0)
}
/** Numbers and predicates the stage builders share: one registry, the `add` shorthand and the state tests. */
function speedrunContext(options: SpeedrunOptions) {
  const eyes = Math.max(1, options.eyes ?? 12)
  const beds = Math.max(1, options.beds ?? 7)
  const buckets = options.portalBuckets ?? 1
  const structureBudgetMs = options.structureBudgetMs ?? 180000
  const registry = new StrategyRegistry()
  const ow = (s: WorldState) => s.dimension === 'overworld'
  const nether = (s: WorldState) => s.dimension === 'the_nether'
  const readyToBuild = (s: WorldState) => ow(s) && !knows(s, 'portal') && amount(s, 'bucket') >= buckets && amount(s, 'lighter') >= 1
  const portalIron = (s: WorldState) => 3 * Math.max(0, buckets - amount(s, 'bucket')) + (amount(s, 'lighter') >= 1 ? 0 : 1)
  const ironTarget = (s: WorldState) => Math.max(options.iron ?? 0, portalIron(s))
  const pearlsNeeded = (s: WorldState) => amount(s, 'pearls') + amount(s, 'eyes') < eyes
  const rodsNeeded = (s: WorldState) => amount(s, 'rods') * 2 + amount(s, 'powder') + amount(s, 'eyes') < eyes
  /** A new portal is worth building only while the Nether still owes eyes (COORD 00:55 S5c: after the Nether the paused
   *  FindStronghold let the planner pick LavaPoolPortal/AcquireDiamondPick — 15–20 min of logs and diamonds for nothing). */
  const eyesOwed = (s: WorldState) => amount(s, 'eyes') < eyes
  const toolsUnavailable = (s: WorldState) => s.facts.nether_tools_ready?.status === 'known' && s.facts.nether_tools_ready.value === false
  // Поток graph (sr27, правило гибкости 06.10), по умолчанию выкл.: ND_GRAPH_TOOLS_PRICE — запас 260 взмахов не допуск к ифритам и
  // бастиону, а цена (стержни добывает меч; этапы уже так делают: ND_BLZ_TOOLS_PRICE, ND_BASTION_TOOLS_PRICE); ND_GRAPH_HP_PRICE — кирка
  // и огнестойкость без порога хп ≥ 12 (риск и так растёт как 20/хп); ND_GRAPH_BARTER_FR — полный бартер на жемчуг приносит FR.
  const toolsPrice = process.env.ND_GRAPH_TOOLS_PRICE === '1'
  const hpPrice = process.env.ND_GRAPH_HP_PRICE === '1'
  const swings = (s: WorldState) => numberFact(s, 'nether_pick_swings', 0)
  // blaze_allowed is the campaign's order «pearls of the active bastion first», not a fire-resistance permit: fire resistance
  // prices the fight (blazeRisk), it does not gate it (user decision 06.10 22:33, AGENTS.md «Гибкость вместо жёстких правил»).
  const frWorkedBastion = (s: WorldState) => fireResHeld(s) && amount(s, 'gold') < 8 &&
    (knows(s, 'fortress') || amount(s, 'pearls') + amount(s, 'eyes') >= 6 ||
      numberFact(s, 'bastion_traded', 0) > 0 || numberFact(s, 'bastion_gold_dug', 0) > 0)
  const closeKnownSpawner = (s: WorldState) => knows(s, 'spawner') &&
    numberFact(s, 'spawner_distance', Infinity) <= 24 && s.health >= 12
  const hotBlazePermit = (s: WorldState) => (knows(s, 'blaze_farm_hot') || closeKnownSpawner(s) || (knows(s, 'fortress') && amount(s, 'rods') >= 2 && s.health >= 14)) &&
    amount(s, 'gold') < 8 && s.health >= 12
  // W193 (w192-l25 s2@25м: до спавнера 9 бл., Δy=1, hp=20, меч+еда+блоки, но кирка сломалась → toolsUnavailable запретил GetBlazeRods!):
  // у уже найденного спавнера (<=24 бл.) стержни добываются мечом, кирка не физический запрет (AGENTS.md гибкость 06.10).
  const blazeAllowed = (s: WorldState) => (toolsPrice || !toolsUnavailable(s) || closeKnownSpawner(s)) && (s.facts.blaze_allowed?.status === 'known'
    ? s.facts.blaze_allowed.value === true : !(pearlsNeeded(s) && knows(s, 'bastion') && !knows(s, 'bastions_exhausted') && !frWorkedBastion(s) && !hotBlazePermit(s)))
  const fireResHeld = (s: WorldState) => knows(s, 'fire_resistance_active') || Number(s.facts.fire_resistance_count?.value ?? 0) >= 1
  /** Death risk of the spawner fight from the state. Fireballs and burning are #is_fire: under fire resistance only the touch
   *  attack hurts. Calibrated on the s1c farm series (06.10, 40 runs that reached the spawner, lockstep/750): death in the blaze
   *  stage 10/27 with FR at the first call, 9/13 without — 0.35 / 0.7; no shield +0.04. */
  // shortcut: scale exposure by remaining health until mortality samples distinguish more than two HP groups.
  const healthExposure = (s: WorldState) => 20 / Math.max(1, Math.min(20, s.health))
  // ND_BLZ_RISK_NOFR=<доля> (blz 21.10, координатор): без FR — по замеру потока blz: 0 доставленных стержней из ~33 сцен у спавнера без FR,
  // ~30 смертей (s21/blz NOTES 01:38–02:07) — 0.9 и выше; тогда граф сам ставит бастион (бартер даёт FR) раньше ифритов. Без переменной — 0.7.
  const riskNoFr = Number(process.env.ND_BLZ_RISK_NOFR) > 0 ? Math.min(1, Number(process.env.ND_BLZ_RISK_NOFR)) : 0.7
  const blazeRisk = (s: WorldState, exposure = healthExposure(s)) =>
    Math.min(1, ((fireResHeld(s) ? 0.35 : riskNoFr) + (amount(s, 'shield') >= 1 ? 0 : 0.04)) * exposure)
  const barsNeeded = (s: WorldState) => ow(s) && !knows(s, 'portal') && amount(s, 'iron') < ironTarget(s) &&
    (amount(s, 'bucket') < buckets || amount(s, 'lighter') < 1) && amount(s, 'stone_tool') >= 1
  const structureAvailable = (s: WorldState, name: string) => knows(s, name) && !knows(s, `${name}_exhausted`) && s.structureSearchMs < structureBudgetMs
  const add = (id: string, skill: string, preconditions: Strategy['preconditions'], expectedEffects: Strategy['expectedEffects'], seconds: number,
    successCondition: Strategy['successCondition'], risk = 0.01, extra: Partial<Strategy> = {}) => {
    const baseCost = (s: WorldState) => seconds * 20 + travelTicks(s, id) + doubtTicks(s, id)
    const stateExtraRisk = (s: WorldState) => duskExposureRisk(s, id, (extra.estimateCost ?? baseCost)(s)) + hungerExposureRisk(s, id)
    const use = NETHER_USE[id]
    const travelEffect = (s: WorldState, e: Effect): Effect => {
      const pos = e.position === undefined ? targetPos(s, id) : e.position
      const next = pos ? { ...e, position: pos } : e
      if (!use || s.facts.nether_pick_swings?.status !== 'known') return next
      const left = Math.max(0, swings(s) - use[0])
      const hunger = Math.max(0, s.hunger - use[1])
      const facts = { ...next.facts, nether_pick_swings: left, ...(left < 100 ? { nether_tools_ready: false } : {}) }
      if (hunger >= 18 || !amount(s, 'food_points')) return { ...next, hunger, facts }
      const eaten = meal({ ...s, hunger })
      return { ...next, facts, hunger: eaten.hunger, inventory: { ...next.inventory, ...eaten.inventory },
        resources: { ...next.resources, food: -eaten.units, food_points: -eaten.points } }
    }
    const wrappedEffects: Strategy['expectedEffects'] = TARGETS[id] || use
      ? s => travelEffect(s, typeof expectedEffects === 'function' ? expectedEffects(s) : expectedEffects)
      : expectedEffects
    const sample = extra.sampleEffects
    const baseExtraRisk = extra.extraRisk
    const baseEstimateRisk = extra.estimateRisk ?? ((s: WorldState) => Math.min(1, risk * healthExposure(s)))
    return registry.register({ id, skill, version: 1, preconditions,
      expectedEffects: wrappedEffects, estimateCost: baseCost, travelTicks: s => travelTicks(s, id),
      timeoutMs: Math.max(120000, seconds * 4000), successCondition, ...extra,
      sampleEffects: sample ? (s, random) => travelEffect(s, sample(s, random)) : undefined,
      extraRisk: s => (baseExtraRisk?.(s) ?? 0) + stateExtraRisk(s),
      estimateRisk: s => Math.min(1, baseEstimateRisk(s) + stateExtraRisk(s)) })
  }
  const has = (key: string, n = 1) => (_before: WorldState, after: WorldState) => amount(after, key) >= n
  const achieved = (key: string) => (_before: WorldState, after: WorldState) => knows(after, key)
  const meal = (s: WorldState) => {
    const result = foodMeal(s.inventory, s.hunger)
    const available = Math.max(0, amount(s, 'food_points') - result.points)
    // Predicted food from a hunt has no invented item name. Price its worst case
    // (one nutrition per bite); raw chicken guarantees at least two per stock unit.
    const gained = Math.min(20 - result.hunger, available)
    if (gained > 0) {
      result.hunger += gained
      result.points += available
      result.units += Math.max(0, amount(s, 'food') - result.units)
      result.ticks += Math.ceil(gained) * 32
    }
    return result
  }
  return { options, eyes, beds, buckets, structureBudgetMs, registry, ow, nether, readyToBuild, portalIron, ironTarget, pearlsNeeded,
    rodsNeeded, eyesOwed, toolsUnavailable, toolsPrice, hpPrice, swings, blazeAllowed, fireResHeld, healthExposure, blazeRisk, barsNeeded, structureAvailable, add, has,
    achieved, meal }
}
type SpeedrunContext = ReturnType<typeof speedrunContext>
/** Overworld basics: wood, stone tools, bread, food, eating and healing. */
function addOverworldBasics(ctx: SpeedrunContext): void {
  const { options, ow, pearlsNeeded, rodsNeeded, toolsUnavailable, add, has, meal } = ctx
  add('AcquireWood', 'wood', s => ow(s) && !amount(s, 'stone_tool') && !amount(s, 'wood'), { atLeast: { wood: 5 } }, 90,
    (before, after) => amount(after, 'wood') >= 5 || (after.inventory.wooden_pickaxe ?? 0) > (before.inventory.wooden_pickaxe ?? 0))
  add('RecoverNetherWood', 'wood', s => ow(s) && knows(s, 'portal') && toolsUnavailable(s) && woodPlanks(s) < 8 &&
    (s.inventory.crafting_table ?? 0) >= 1 && s.facts.nether_pick_swings?.status === 'known' &&
    (pearlsNeeded(s) || rodsNeeded(s)), s => ({ atLeast: { wood: 8 },
      ...(Number(s.facts.nether_pick_swings?.value) >= 260 ? { facts: { nether_tools_ready: true } } : {}) }), 90,
    (before, after) => woodPlanks(after) >= 8 &&
      (Number(before.facts.nether_pick_swings?.value) < 260 || knows(after, 'nether_tools_ready')), 0.01,
    // W8-3a: from a deep underground portal (y < 10, e.g. DeepLavaPortal at y=-54), climbing 118 blocks up for
    // surface wood and back down pays realistic round-trip ascent ticks + climb/cave risk, so EnterNether wins immediately.
    { travelTicks: s => travelTicks(s, 'RecoverNetherWood') + 2 * deepSurfaceAscentTicks(s),
      estimateCost: s => 90 * 20 + travelTicks(s, 'RecoverNetherWood') + 2 * deepSurfaceAscentTicks(s),
      extraRisk: s => deepSurfaceAscentRisk(s),
      estimateRisk: s => Math.min(1, 0.01 * ctx.healthExposure(s) + deepSurfaceAscentRisk(s)) })
  add('AcquireStoneTools', 'stone', s => ow(s) && (amount(s, 'wood') >= 1 || s.inventory.wooden_pickaxe > 0) && !amount(s, 'stone_tool'),
    s => ({ atLeast: { stone_tool: 1, blocks: 24 },
      ...(knows(s, 'portal') && toolsUnavailable(s) ? { facts: { nether_tools_ready: true, nether_pick_swings: 260 } } : {}) }),
    90, has('stone_tool'))
  add('PrepareBread', 'prepareBread', s => !!carriedBread(s.inventory), s => {
    const inventory = carriedBread(s.inventory)!.plan.inventory
    const count = (items: Record<string, number>, pattern: RegExp) => Object.entries(items).reduce((n, [name, quantity]) => n + (pattern.test(name) ? quantity : 0), 0)
    return { inventory: Object.fromEntries(Object.entries(inventory).map(([name, quantity]) => [name, quantity - (s.inventory[name] ?? 0)])),
      resources: { food: foodUnits(inventory) - foodUnits(s.inventory), food_points: foodPoints(inventory) - foodPoints(s.inventory),
        wood: count(inventory, WOOD_AND_PLANKS) - count(s.inventory, WOOD_AND_PLANKS),
        blocks: count(inventory, /_planks$/) - count(s.inventory, /_planks$/) } }
  }, 20, (before, after) => (after.inventory.bread ?? 0) > (before.inventory.bread ?? 0), 0,
  // shortcut: use the existing local-craft prior until bread receipts supply a measured duration.
  { progressCondition: (before, after) => (after.inventory.wheat ?? 0) > (before.inventory.wheat ?? 0) })
  // The hunt is an overworld skill (foodRun: toSurface, animals): in the Nether it climbed to the roof (sr27 graph) — not offered there.
  // From deep underground (y < 10, e.g. DeepLavaPortal at y=-54), hunting surface animals pays realistic ascent ticks + climb/night risk.
  add('FindFood', 'food', s => s.dimension !== 'the_end' && s.dimension !== 'the_nether' && amount(s, 'food') < 3 && (!knows(s, 'end_ready') || options.endPrepPrice === true), { atLeast: { food: 8, food_points: 16 } }, 90, has('food', 3), 0.025,
    { travelTicks: s => travelTicks(s, 'FindFood') + deepSurfaceAscentTicks(s),
      estimateCost: s => 90 * 20 + travelTicks(s, 'FindFood') + deepSurfaceAscentTicks(s),
      extraRisk: s => deepSurfaceAscentRisk(s),
      estimateRisk: s => Math.min(1, 0.025 * ctx.healthExposure(s) + deepSurfaceAscentRisk(s)),
      progressCondition: (before, after) => amount(after, 'food') > amount(before, 'food') || amount(after, 'food_points') > amount(before, 'food_points') || amount(after, 'beds') > amount(before, 'beds') })
  // В прогнозе поездки перекус уже включён в шаги Ада. На реальном наблюдении можно поесть и при сытости 19.
  add('EatFood', 'eatFood', s => s.hunger < 20 && amount(s, 'food_points') > 0 &&
    (s.hunger < 18 || s.facts.entered_nether?.source !== 'inferred'),
    s => { const eaten = meal(s); return { hunger: eaten.hunger, inventory: eaten.inventory,
      resources: { food: -eaten.units, food_points: -eaten.points } } }, 1.6,
    (before, after) => after.hunger > before.hunger, 0,
    { estimateCost: s => meal(s).ticks, modelCost: true })
  add('Heal', 'heal', s => s.health < 18 && amount(s, 'food') >= 1, { health: 18, hunger: 20 }, 40, (_b, a) => a.health >= 18, 0)
}
/** Iron for the portal kit: structure loot first, mining after the search budget, then the bucket and the lighter. */
function addIronStrategies(ctx: SpeedrunContext): void {
  const { options, buckets, structureBudgetMs, registry, ow, readyToBuild, portalIron, ironTarget, barsNeeded, structureAvailable, add } = ctx
  const scoutMs = Math.min(structureBudgetMs, options.scoutBudgetMs ?? structureBudgetMs)
  add('ScoutStructures', 'scoutStructures', s => barsNeeded(s) && s.structureSearchMs < scoutMs &&
    !['village', 'shipwreck', 'treasure'].some(name => structureAvailable(s, name)) &&
    ['village', 'shipwreck', 'treasure'].some(name => unknown(s, name)),
    s => ({ structureSearchMs: Math.max(0, structureBudgetMs - s.structureSearchMs) }),
    180, (_b, a) => a.structureSearchMs >= structureBudgetMs || ['village', 'shipwreck', 'treasure'].some(name => structureAvailable(a, name)), 0.01)
  const loot: Array<[string, string, number, number]> = [['VillageIron', 'village', 4, 80], ['ShipwreckIron', 'shipwreck', 5, 150], ['TreasureIron', 'treasure', 9, 120]]
  for (const [id, place, bars, seconds] of loot) add(id, 'structureIron', s => barsNeeded(s) && structureAvailable(s, place),
    s => ({ resources: { iron: bars }, facts: { [`${place}_exhausted`]: true }, structureSearchMs: Math.min(structureBudgetMs - s.structureSearchMs, seconds * 1000) }), seconds,
    (b, a) => amount(a, 'iron') > amount(b, 'iron'), 0.02, {
      command: () => ({ skill: 'structureIron', strategy: id, params: { kind: place, budgetSeconds: structureBudgetMs / 1000 } }),
      progressCondition: (before, after) => {
        const at = before.facts[`${place}_position`]?.value
        return !!at && typeof at === 'object' && !!before.position && !!after.position && before.dimension === after.dimension &&
          Math.hypot(after.position.x - at.x, after.position.z - at.z) < Math.hypot(before.position.x - at.x, before.position.z - at.z)
      }
    })
  add('MineIron', 'iron', s => barsNeeded(s) && (s.structureSearchMs >= scoutMs ||
    ['village', 'shipwreck', 'treasure'].every(name => !structureAvailable(s, name) && !unknown(s, name))), s => ({ atLeast: { iron: ironTarget(s) } }), 180,
    (before, after) => amount(after, 'iron') >= ironTarget(before) || (!(options.iron! > 0) && readyToBuild(after)), 0.04)
  add('CraftPortalKit', 'portalKit', s => ow(s) && !knows(s, 'portal') && amount(s, 'iron') >= portalIron(s) && (amount(s, 'bucket') < buckets || !amount(s, 'lighter')),
    s => ({ resources: { iron: -portalIron(s) }, atLeast: { bucket: buckets, lighter: 1 } }), 20, (_b, a) => amount(a, 'bucket') >= buckets && amount(a, 'lighter') >= 1, 0,
    // shortcut: reuse exploration prices until flint searches have their own calibrated samples.
    { estimateCost: s => 400 + (!amount(s, 'lighter') && !s.inventory.flint && !s.inventory.gravel ? registry.get('ScoutLava')!.estimateCost(s) : 0),
      estimateRisk: s => !amount(s, 'lighter') && !s.inventory.flint && !s.inventory.gravel ? registry.get('ScoutLava')!.estimateRisk(s) : 0, modelCost: true,
      progressCondition: (before, after) => numberFact(after, 'flint_search_views', 0) > numberFact(before, 'flint_search_views', 0) ||
      Math.min(buckets, amount(after, 'bucket')) > Math.min(buckets, amount(before, 'bucket')) ||
      ['flint', 'gravel', 'iron_ingot'].some(item => {
        const needed = item === 'iron_ingot' ? portalIron(before) : 1
        return Math.min(needed, after.inventory[item] ?? 0) > Math.min(needed, before.inventory[item] ?? 0)
      }) })
}
/** The Nether portal: lava pool cast, ruined portal or obsidian, then the Nether prep and entry. */
function addPortalStrategies(ctx: SpeedrunContext): void {
  const { options, eyes, registry, ow, readyToBuild, pearlsNeeded, eyesOwed, structureAvailable, add, has, achieved } = ctx
  add('GetWater', 'water', s => readyToBuild(s) && !amount(s, 'water') && amount(s, 'obsidian') < 10, { atLeast: { water: 1 } }, 40, has('water'), 0.015)
  add('ScoutLava', 'scoutLava', s => readyToBuild(s) && eyesOwed(s) && amount(s, 'water') >= 1 && unknown(s, 'lava'), { facts: { lava: true } }, 60, achieved('lava'), 0.02,
    options.deepLava ? { estimateCost: s => lavaSearchSeconds(s) * 20 + deepSurfaceAscentTicks(s), modelCost: true,
      extraRisk: deepSurfaceAscentRisk,
      estimateRisk: s => Math.min(1, .02 * ctx.healthExposure(s) + deepSurfaceAscentRisk(s)) } : {})
  if (options.deepLava) add('DeepLavaPortal', 'deepLavaCast', s => readyToBuild(s) && eyesOwed(s) &&
    amount(s, 'stone_tool') > 0, { facts: { portal: true } }, 600, achieved('portal'), 0.06,
    { estimateCost: s => deepLavaPrice(s).seconds * 20, modelCost: true, timeoutMs: 960000,
      estimateRisk: s => Math.min(1, (.06 + (amount(s, 'water') ? 0 : .015)) * 20 / Math.max(1, Math.min(20, s.health))),
      command: s => ({ skill: 'deepLavaCast', strategy: 'DeepLavaPortal', params: { budgetSeconds: Math.min(900, Math.ceil(deepLavaPrice(s).seconds * 1.5)) } }),
      progressCondition: (a, b) => (!!a.position && !!b.position && (b.position.y < a.position.y - 4 ||
        (a.position.y <= -50 && Math.hypot(b.position.x - a.position.x, b.position.z - a.position.z) >= 8))) ||
        amount(b, 'water') > amount(a, 'water'),
      retryCondition: (a, b) => a.dimension === b.dimension && (!!a.position && !!b.position &&
        Math.hypot(b.position.x-a.position.x, b.position.y-a.position.y, b.position.z-a.position.z) >= 8 ||
        ['torch', 'stone_pickaxe', 'iron_pickaxe', 'water_bucket'].some(k => (b.inventory[k] || 0) > (a.inventory[k] || 0))) })
  const approach = (s: WorldState) => poolApproachSeconds(s.position, targetPos(s, 'LavaPoolPortal'), knows(s, 'lava_source'), s.hunger) * 20
  add('LavaPoolPortal', 'cast', s => readyToBuild(s) && eyesOwed(s) && amount(s, 'water') >= 1 && knows(s, 'lava'), { facts: { portal: true } }, CAST_SECONDS, achieved('portal'), 0.04,
    { travelTicks: approach, estimateCost: s => CAST_SECONDS * 20 + approach(s) + doubtTicks(s, 'LavaPoolPortal'),
      // Общий этап cast включал поиск и спуск. Его замеры годятся только для
      // полного маршрута, пока нет точки подхода и отдельной глубокой проходки.
      costAliases: s => options.deepLava || targetPos(s, 'LavaPoolPortal') ? [] : ['cast'] })
  add('RuinedPortal', 'ruinedPortal', s => ow(s) && !knows(s, 'portal') && structureAvailable(s, 'ruined_portal') && amount(s, 'stone_tool') >= 1,
    { facts: { portal: true, ruined_portal_exhausted: true } }, 100, achieved('portal'), 0.025)
  // Priors of the diamond fallback from the legacy campaign stages (S8c 07.10, farm/results/*/campaign.log: first stage turn →
  // its ВЕХА; fresh-A*, ow-*, rt*, s5c-f*): diamond entered 46, done 9 (median 15 min), died 16; obsidian 8 / 3 (median 12 min),
  // 0 deaths. Seconds = median / Laplace success share, risk = Laplace death share. Was 600 / 200 s at 0.05 / 0.035 — unmeasured
  // and optimistic, so the blind graph planned diamonds over scouting lava. Frame of carried obsidian: 2 legacy samples of 4 min
  // include the walk; 10 placements and a light with clearing ~90 s (was 45).
  add('AcquireDiamondPick', 'diamond', s => ow(s) && !knows(s, 'portal') && eyesOwed(s) && amount(s, 'iron') >= 3 && !amount(s, 'diamond_pick'),
    { resources: { iron: -3 }, atLeast: { diamond_pick: 1 } }, Math.round(900 / ((9 + 1) / (46 + 2))), has('diamond_pick'), (16 + 1) / (46 + 2))
  add('MineObsidian', 'obsidian', s => ow(s) && !knows(s, 'portal') && amount(s, 'diamond_pick') >= 1 && amount(s, 'water') >= 1 && amount(s, 'obsidian') < 10,
    { atLeast: { obsidian: 10 } }, Math.round(720 / ((3 + 1) / (8 + 2))), has('obsidian', 10), (0 + 1) / (8 + 2),
    // W10-2: credit carried partial obsidian (>=4) and deep aquifer proximity (y<=-20) with diamond_pick + water
    // so the planner finishes the last few obsidian (9.4s each) instead of wandering 50m chasing stale lava.
    { modelCost: true,
      estimateCost: s => {
        const missing = Math.max(1, 10 - amount(s, 'obsidian'))
        const deep = !!s.position && s.position.y <= -20
        const hasPartial = amount(s, 'obsidian') >= 4
        if (deep || (hasPartial && knows(s, 'lava'))) {
          const searchSec = knows(s, 'lava') ? 20 : 90
          return (searchSec + missing * 12) * 20
        }
        if (hasPartial) {
          const descentSec = s.position ? Math.max(0, s.position.y + 54) * 2.5 : 150
          return (descentSec + 90 + missing * 12) * 20
        }
        return Math.round(720 / ((3 + 1) / (8 + 2))) * 20
      },
      estimateRisk: s => {
        const deep = !!s.position && s.position.y <= -20
        const hasPartial = amount(s, 'obsidian') >= 4
        const base = (deep && hasPartial) ? 0.03 : (deep || hasPartial) ? 0.05 : (0 + 1) / (8 + 2)
        return Math.min(1, base * ctx.healthExposure(s))
      },
      progressCondition: (before, after) => amount(after, 'obsidian') > amount(before, 'obsidian') })
  add('ObsidianPortal', 'portal', s => ow(s) && !knows(s, 'portal') && amount(s, 'obsidian') >= 10 && amount(s, 'lighter') >= 1,
    { resources: { obsidian: -10 }, facts: { portal: true } }, 90, achieved('portal'), 0.01)
  // ND_GRAPH_ENTER_HUNGRY (graph sr27, по просьбе ow; выкл.): запас еды на вход (nether_ready ← netherFoodNeed) — не физика. Вход с
  // меньшим запасом — риск: по 0.03 за недостающую до 4 порцию и 0.03 при сытости < 10 (в Аду не лечиться); сборы PrepareNether несут
  // и риск охоты (FindFood), а не только её время. Кирка остаётся условием: без неё в Аду ни укрытия, ни пополнения.
  // Deep underground lit portals (y < 10, e.g. DeepLavaPortal at y=-54) or nearby lit portals (<=24 bl. with blocks & hp>=14) always
  // offer direct priced entry so A* does not abandon a lit underground portal to climb 120+ blocks for surface food.
  const portalPos = (s: WorldState): { x: number; y: number; z: number } | null => {
    const at = s.facts.portal_position
    return at?.status === 'known' && at.value && typeof at.value === 'object' ? at.value as { x: number; y: number; z: number } : null
  }
  const isDeepPortal = (s: WorldState): boolean => {
    const p = portalPos(s)
    return (!!s.position && s.position.y < 10) || (p !== null && p.y < 10)
  }
  const directPortalAccess = (s: WorldState): boolean => {
    if (!ow(s) || !knows(s, 'portal') || amount(s, 'stone_tool') < 1) return false
    if (isDeepPortal(s)) return true
    if (process.env.ND_GRAPH_ENTER_HUNGRY === '0') return false
    const p = portalPos(s)
    return !!s.position && !!p && Math.hypot(p.x - s.position.x, p.z - s.position.z) <= 24 && amount(s, 'blocks') >= 16
  }
  const directPortalEntry = (s: WorldState) => s.health >= 14 && directPortalAccess(s)
  const enterHungry = process.env.ND_GRAPH_ENTER_HUNGRY === '1'
  // READY.nether разрешает вход даже при хп < 14. Потеря быстрого входа не отменяет цену голода (W129/s3).
  const hungerRisk = (s: WorldState) => {
    if (!enterHungry && !directPortalAccess(s)) return 0
    const food = amount(s, 'food')
    if (knows(s, 'nether_ready') && !foodReturnNeeded(food, s.health, s.hunger)) return 0
    const base = 0.03 * Math.max(0, 4 - food) + (s.hunger < 10 ? 0.03 : 0)
    // W140 (старт 3: портал зажжён на ~24-й мин, hp 20, food 0 — граф всё равно выбирал FindFood, вход в Ад
    // отложили «ради еды» и бот сгорел): когда портал известен, бот безопасен (hp ≥ 12) и не ночь — голод в Аду
    // цена, а не ворота (AGENTS 06.10 «гибкость»): охота поверху (подъём + exposure) дороже входа с голодом.
    // Уменьшить цену голода, чтобы EnterNether обошёл FindFood по цене. Ночь (W123/W129) — полная цена (риск).
    // W140 (старт 3): «голод в Аду — цена, а не ворота» (принцип AGENTS 06.10) — при готовом портале,
  // безопасном боте и НЕ ночью (ночь оставляет полную цену — W123/W129 не трогаем) голод — лишь small surcharge,
  // а не 0.12, иначе граф шлёт за едой вместо входа. Только для дефолтного режима (enterHungry unset):
  // явный ND_GRAPH_ENTER_HUNGRY='1' — тестовый режим градиента цены еды (graph-prices-sr27), его не трогаем.
  if (!enterHungry && knows(s, 'portal') && !isNightState(s) && s.health >= 12) return Math.min(0.03, base)
    return base
  }
  // Подготовка обещает еду. Охота в её составе стоит столько же времени и риска,
  // сколько FindFood до литья, даже если прямой вход в Ад пока не предлагается.
  const prepHuntRisk = (s: WorldState) => amount(s, 'food') < 8 ? registry.get('FindFood')!.estimateRisk(s) : 0
  add('PrepareNether', 'prep', s => ow(s) && knows(s, 'portal') && !knows(s, 'nether_ready'), { facts: { nether_ready: true }, atLeast: { food: 6, food_points: 12 } },
    90, achieved('nether_ready'), 0.01,
    { estimateCost: s => 90 * 20 + (amount(s, 'food') < 8 ? registry.get('FindFood')!.estimateCost(s) : 0), modelCost: true,
      extraRisk: prepHuntRisk, estimateRisk: s => Math.min(1, 0.01 + prepHuntRisk(s)) })
  add('EnterNether', 'enterNether', s => ow(s) && knows(s, 'portal') && (knows(s, 'nether_ready') || (enterHungry && amount(s, 'stone_tool') >= 1) || directPortalEntry(s)) &&
    (pearlsNeeded(s) || amount(s, 'rods') * 2 + amount(s, 'powder') + amount(s, 'eyes') < eyes),
    { dimension: 'the_nether', facts: { entered_nether: true, food_return_seconds: 0 } }, 30, (_b, a) => a.dimension === 'the_nether', 0.01,
    { extraRisk: hungerRisk,
      estimateRisk: (s: WorldState) => Math.min(1, 0.01 * ctx.healthExposure(s) + hungerRisk(s)) })
  const missing = (s: WorldState) => numberFact(s, 'food_return_seconds', 0) > 0 ? foodReturnMissing(amount(s, 'food')) : 0
  // An empty repeat trip also postpones the same exposed climb to the subsequent supply visit.
  surcharge(registry, 'EnterNether', s => numberFact(s, 'food_return_seconds', 0) * missing(s) * 20,
    s => deepSurfaceAscentRisk(s) * missing(s))
}
/** Pearls in the Nether: bastions, barter (with the gold economy when enabled) and the endermen hunt. */
function addPearlStrategies(ctx: SpeedrunContext): void {
  const { options, eyes, nether, pearlsNeeded, rodsNeeded, blazeAllowed, toolsUnavailable, toolsPrice, swings, fireResHeld, add } = ctx
  const economy = options.economy === true
  const barter = (s: WorldState) => cachedBarterPlan(barterSituation(s, eyes))
  const goldLeft = (s: WorldState) => barterSituation(s, eyes).here?.gold ?? 0
  const othersLeft = (s: WorldState) => numberFact(s, 'bastions_left', 0)
  const searches = (s: WorldState) => numberFact(s, 'bastion_searches', 0)
  const pearlsHeld = (s: WorldState) => amount(s, 'pearls') + amount(s, 'eyes')
  const tradeIngots = new Map<string, number>()
  /** Ingots a trade of the carried gold uses on average: all of it, or E[ingots to the deficit] when that is less. */
  const tradeUse = (s: WorldState) => {
    const situation = barterSituation(s, eyes)
    const deficit = Math.max(0, Math.ceil(eyes - situation.pearls))
    const key = `${deficit}/${situation.delivery}`
    if (!tradeIngots.has(key)) tradeIngots.set(key, expectedIngots({ ender_pearl: deficit }, situation.delivery))
    return Math.min(situation.gold, tradeIngots.get(key)!)
  }
  const pearlsDone = (_b: WorldState, a: WorldState) => pearlsHeld(a) >= eyes
  // В прогнозе учитываем только имеющееся золото и остаток текущего бастиона. Дробные жемчужины — матожидание.
  const projectTrade = (s: WorldState, mine: boolean): Effect => {
    const { delivery, gold, here } = barterSituation(s, eyes)
    const deficit = Math.max(0, eyes - pearlsHeld(s))
    const rate = meanPerIngot('ender_pearl', delivery)
    const budget = gold + (mine ? here?.gold ?? 0 : 0)
    const used = Math.min(budget, rate ? deficit / rate : Infinity)
    const fr = process.env.ND_GRAPH_BARTER_FR === '1' && !fireResHeld(s) &&
      1 - (1 - meanPerIngot('fire_resistance', delivery)) ** used >= 0.5
    return { resources: { gold: -Math.min(gold, used), pearls: Math.min(deficit, budget * rate) },
      facts: { ...(mine ? { bastions_exhausted: true } : {}), blaze_allowed: true, ...(fr ? { fire_resistance_count: 1 } : {}) } }
  }
  // В симуляторе разыгрываем целые стопки за каждый слиток. Проверка шанса всей партии до этого броска удвоила бы риск.
  const sampleTrade = (s: WorldState, random: () => number, mine = false): Effect => {
    const { delivery, gold, here } = barterSituation(s, eyes)
    const chances = perIngot('ender_pearl', delivery)
    const potion = meanPerIngot('fire_resistance', delivery)
    const budget = gold + (mine ? here?.gold ?? 0 : 0)
    let spent = 0, pearls = 0, fr = false
    while (spent < budget && pearlsHeld(s) + pearls < eyes) {
      spent++
      let r = random()
      for (let c = 1; c < chances.length; c++) { r -= chances[c]!; if (r < 0) { pearls += c; break } }
      if (r >= 0 && r < potion) fr = true
    }
    return { resources: { gold: -Math.min(gold, spent), pearls },
      facts: { ...(mine ? { bastions_exhausted: true } : {}), blaze_allowed: true, ...(fr && !fireResHeld(s) ? { fire_resistance_count: 1 } : {}) } }
  }
  add('FindBastions', 'findBastions', s => nether(s) && pearlsNeeded(s) && unknown(s, 'bastion'), { facts: { bastion: true } }, 90, (_b, a) => !unknown(a, 'bastion'), 0.035)
  // W201 (w200-l25 s3@1.2..20м: крепость в 53 бл. известна, но 3 прохода FindBastions увели на 145 бл. прочь):
  // после 1 сухого поиска бастиона при известной крепости дальнейший слепой поиск дороже забора стержней в крепости!
  if (!economy) {
    const dryBastionSearchWithFortress = (s: WorldState) =>
      knows(s, 'fortress') && rodsNeeded(s) && unknown(s, 'bastion') && numberFact(s, 'bastion_searches', 0) >= 1
    surcharge(ctx.registry, 'FindBastions',
      s => dryBastionSearchWithFortress(s) ? 240 * 20 : 0,
      s => dryBastionSearchWithFortress(s) ? 0.04 : 0)
  }
  // A paid batch and a mining visit compete at the same prices as the campaign. One ingot
  // is a real roll, even when the only trader in sight is away from a known bastion.
  // The wear reserve already carries a time/risk price. A worn iron pick still mines a gold block.
  const mineAlso = (s: WorldState) => !barterGold(s) ||
    ((amount(s, 'iron_pick') > 0 || knows(s, 'bastion_chest_tools_ready')) && barter(s).action === 'mine')
  if (!economy) add('BastionBarter', 'bastion', s => nether(s) && pearlsNeeded(s) && knows(s, 'bastion') && !knows(s, 'bastions_exhausted') &&
    (barterGold(s) > 0 || !toolsUnavailable(s) || knows(s, 'bastion_chest_tools_ready') || (toolsPrice && amount(s, 'iron_pick') >= 1 && swings(s) >= 40)),
    s => projectTrade(s, mineAlso(s)), 180, pearlsDone, 0.08,
    { retryCondition: bastionSiteChanged, sampleEffects: (s, random) => sampleTrade(s, random, mineAlso(s)) })
  add('PiglinBarter', 'piglinBarter', s => nether(s) && pearlsNeeded(s) && barterGold(s) > 0 &&
    (knows(s, 'barter_trader_seen') || knows(s, 'bastion') || knows(s, 'bastions_exhausted')),
    economy ? (s: WorldState) => {
      const used = tradeUse(s)
      // A partial trade leaves the remaining deficit available to the hunt strategy.
      const reached = used < barterGold(s) || pearlsHeld(s) + used * meanPerIngot('ender_pearl', barterSituation(s, eyes).delivery) >= eyes
      return { resources: { gold: -used, pearls: used * meanPerIngot('ender_pearl', barterSituation(s, eyes).delivery) },
        ...(reached ? { atLeast: { pearls: eyes - amount(s, 'eyes') } } : {}), facts: { blaze_allowed: true } }
    } : s => projectTrade(s, false), 150, pearlsDone, 0.025,
    { retryCondition: (failed, current) => ['gold', 'pearls', 'eyes'].some(key => amount(failed, key) !== amount(current, key)) ||
        (!knows(failed, 'barter_trader_seen') && knows(current, 'barter_trader_seen')) || bastionSiteChanged(failed, current),
      sampleEffects: sampleTrade,
      estimateCost: s => (barter(s).options.find(o => o.action === 'trade')?.firstSeconds ?? 0) * 20,
      modelCost: true, ...(economy ? { timeRetry: true } : {}) })
  // W170 + W177 + W190:
  // 1) когда огнестойкость уже в рюкзаке, стержни нужны, а свободного золота на торг нет (<8 сл.) -> сначала стержни;
  // 2) W190 (w189-l25 s1@54м: 3/6 стержней на живом спавнере, hp=20, gold=1, бастион в 210 бл.):
  //    когда бот уже в процессе фарма стержней в известной крепости (rods>=1, rodsNeeded, hp>=14, gold<8),
  //    бросать живой спавнер ради 200-бл. рейса в бастион или охоты на эндерменов дороже, чем добить оставшиеся стержни на месте!
  const midBlazeFarmAtFortress = (s: WorldState) =>
    knows(s, 'fortress') && amount(s, 'rods') >= 1 && rodsNeeded(s) && blazeAllowed(s) &&
    amount(s, 'gold') < 8 && s.health >= 14
  const frRodsBeforeExtraPearls = (s: WorldState) =>
    fireResHeld(s) && rodsNeeded(s) && blazeAllowed(s) && amount(s, 'gold') < 8 &&
    (knows(s, 'fortress') || pearlsHeld(s) >= 6 || numberFact(s, 'bastion_traded', 0) > 0 || numberFact(s, 'bastion_gold_dug', 0) > 0)
  // W198 (w197-l25 s1@12..19м: с 7 жемчуга + 2× FR + 35 проторгованных слитков граф откатил в тот же бастион на брута!):
  // когда бастион уже отработан (FR>=1 и pearls>=6 или traded>=20), возврат в него за остатками дороже поиска крепости.
  const frBastionWorkedBeforeFortress = (s: WorldState) =>
    fireResHeld(s) && rodsNeeded(s) && blazeAllowed(s) && amount(s, 'gold') < 8 &&
    (pearlsHeld(s) >= 6 || numberFact(s, 'bastion_traded', 0) >= 20)
  // W203 (w202-l25 s3@7..61м: при известной крепости и на паузе/без бастиона граф 28 мин гонял слепой HuntEndermen
  // при endermenPrice=900с/жемч. вместо GetBlazeRods в 53 бл.!): без увиденного искажённого леса (endermenPrice > 300)
  // слепая охота на эндерменов дороже и рискованнее забора стержней у уже найденной крепости (гибкая цена, не запрет).
  const blindEndermenOverKnownFortress = (s: WorldState) =>
    knows(s, 'fortress') && rodsNeeded(s) && blazeAllowed(s) &&
    (!knows(s, 'bastion') || knows(s, 'bastions_exhausted')) &&
    amount(s, 'gold') < 8 && s.health >= 14 && endermenPrice(s) > 300
  const frBeforeRodsPenalty = (s: WorldState) =>
    (frRodsBeforeExtraPearls(s) || midBlazeFarmAtFortress(s) || (fireResHeld(s) && knows(s, 'fortress') && rodsNeeded(s) && blazeAllowed(s)))
      ? 1200
      : (blindEndermenOverKnownFortress(s) ? 240 * 20 : 0)
  if (!economy) {
    surcharge(ctx.registry, 'BastionBarter',
      s => frBastionWorkedBeforeFortress(s) ? 480 * 20 : ((frRodsBeforeExtraPearls(s) || midBlazeFarmAtFortress(s)) ? 240 * 20 : 0),
      s => frBastionWorkedBeforeFortress(s) ? 0.15 : ((frRodsBeforeExtraPearls(s) || midBlazeFarmAtFortress(s)) ? 0.08 : 0))
  }
  add('HuntEndermen', 'pearls', s => nether(s) && pearlsNeeded(s),
    s => ({ atLeast: { pearls: eyes - amount(s, 'eyes') } }), 600, pearlsDone, 0.07,
    // S1f: цена охоты — и в графе по умолчанию — недостача × факт кампании endermen_seconds_per_pearl (лес увиден 240 с, не видел 900,
    // два пустых захода 3600, дальше — по своим заходам), а не постоянные 600 с. ND_EM_PRICE=0 — прежние 600 с вне экономики.
    economy || process.env.ND_EM_PRICE !== '0'
      ? { estimateCost: s => Math.max(0, eyes - pearlsHeld(s)) * endermenPrice(s) * 20 + frBeforeRodsPenalty(s), modelCost: true,
          extraRisk: s => blindEndermenOverKnownFortress(s) ? 0.08 : 0,
          estimateRisk: s => Math.min(1, 0.07 * ctx.healthExposure(s) + (blindEndermenOverKnownFortress(s) ? 0.08 : 0)) }
      : { estimateCost: s => 600 * 20 + frBeforeRodsPenalty(s),
          extraRisk: s => blindEndermenOverKnownFortress(s) ? 0.08 : 0,
          estimateRisk: s => Math.min(1, 0.07 * ctx.healthExposure(s) + (blindEndermenOverKnownFortress(s) ? 0.08 : 0)) })
  if (economy) {
    // Gold is a resource: mine the batch the barter model asks for, then trade it (PiglinBarter); stop and move by the same model.
    const batch = (s: WorldState) => Math.min(goldLeft(s), barter({ ...s, resources: { ...s.resources, gold: 0 } }).options.find(o => o.action === 'mine')?.batch || 27)
    add('AcquireGold', 'bastionGold', s => nether(s) && pearlsNeeded(s) && knows(s, 'bastion') && !knows(s, 'bastions_exhausted') &&
      !toolsUnavailable(s) && goldLeft(s) > 0 && mineAlso(s),
      s => ({ resources: { gold: batch(s) }, facts: { bastion_gold_left: goldLeft(s) - batch(s) } }), 0,
      // Risk: the bastion skill that mines this gold died 0 times in 165 graph attempts (graph-ne-*, 05–06.10); 0.01 until AcquireGold has its own.
      (b, a) => amount(a, 'gold') > amount(b, 'gold'), 0.01,
      { estimateCost: s => (batch(s) * barterSituation(s, eyes).timing.mineSecondsPerIngot + DEFAULT_TIMING.switchSeconds) * 20 + travelTicks(s, 'AcquireGold') + (frRodsBeforeExtraPearls(s) ? 240 * 20 : 0),
        estimateRisk: s => 0.01 + (frRodsBeforeExtraPearls(s) ? 0.08 : 0),
        modelCost: true, timeoutMs: 900000, command: s => ({ skill: 'bastionGold', strategy: 'AcquireGold', params: { ingots: batch(s) } }) })
    // Carried gold does not block a move: when trading here keeps failing, the next site's piglins re-admit PiglinBarter.
    const site = (s: WorldState) => numberFact(s, 'bastion_site', 0) + 1
    add('MoveToNextBastion', 'bastionMove', s => nether(s) && pearlsNeeded(s) && othersLeft(s) >= 1 && (goldLeft(s) < 27 || amount(s, 'gold') >= 8),
      s => ({ facts: { bastion: true, bastions_exhausted: false, bastion_gold_left: numberFact(s, 'next_bastion_gold', BASTION_GOLD), bastions_left: othersLeft(s) - 1, bastion_site: site(s) } }),
      0, bastionSiteChanged, 0.04,
      { estimateCost: s => (numberFact(s, 'next_bastion_distance', 300) / SPEED + DEFAULT_TIMING.switchSeconds) * 20, modelCost: true, timeoutMs: 900000 })
    add('SearchNextBastion', 'findBastions', s => nether(s) && pearlsNeeded(s) && goldLeft(s) <= 0 && othersLeft(s) <= 0 && searches(s) < 1,
      s => ({ facts: { bastion: true, bastions_exhausted: false, bastion_gold_left: BASTION_GOLD, bastion_searches: searches(s) + 1, bastion_site: site(s) } }),
      300, (b, a) => bastionSiteChanged(b, a) || goldLeft(a) > goldLeft(b), 0.05)
  }
  if (process.env.ND_OW_KIT_PICK === '1') {
    // W80–110: без железной кирки 19 из 38 походов тратили на BastionBarter медиану 888 с, золотых блоков 0.
    const ingotsMissing = (s: WorldState) => 3 - amount(s, 'iron') - amount(s, 'raw_iron')
    const needsPick = (s: WorldState) => s.resources.iron_pick === 0 && pearlsNeeded(s) && amount(s, 'gold') < 8 &&
      !knows(s, 'bastions_exhausted') && ingotsMissing(s) > 0
    // shortcut: считаем долю от комплекта (ведро, огниво, кирка), пока нет отдельной статистики добора.
    const share = (s: WorldState) => ingotsMissing(s) / (3 * ctx.buckets + 1 + 3)
    // W160 (w159-l3-fullrun s4@65→127м: 57 мин в MineBastionIron на y=-54 после cast 10/10 при planks=2):
    // В 1.21.11 ore_iron_middle кончается на y=-24 (глубокий сланец y<-20 — редкий ore_iron_small + в 2× медленнее копка +
    // подъём на y=16 и возврат к порталу на y=-54). Учитываем реальную цену сланца и нехватки дерева, не отменяя дешёвый добор наверху (W121).
    const deepIronPenaltySec = (s: WorldState) => {
      if (!s.position || s.position.y >= -20) return 0
      const climbAndDeepslate = Math.round((16 - s.position.y) * 14 * (ingotsMissing(s) / 3))
      const lowWood = woodPlanks(s) < 12 ? 360 : 0
      return climbAndDeepslate + lowWood
    }
    const deepIronRisk = (s: WorldState) =>
      s.position && s.position.y < -20 ? (woodPlanks(s) < 12 ? 0.12 : 0.04) : 0
    surcharge(ctx.registry, economy ? 'AcquireGold' : 'BastionBarter', s => needsPick(s) ? 888 * 20 : 0)
    add('MineBastionIron', 'iron', s => ctx.ow(s) && knows(s, 'portal') && needsPick(s) && s.inventory.stone_pickaxe > 0 &&
      woodPlanks(s) >= (s.inventory.crafting_table ? 0 : 4) + (s.inventory.stick >= 2 ? 0 : 2),
      s => ({ resources: { iron: -amount(s, 'iron'), raw_iron: -amount(s, 'raw_iron') }, atLeast: { iron_pick: 1 } }),
      180, (_b, s) => amount(s, 'iron_pick') > 0 || ingotsMissing(s) <= 0, 0.04, {
        estimateCost: s => ctx.registry.get('MineIron')!.estimateCost(s) * share(s) + travelTicks(s, 'EnterNether') + deepIronPenaltySec(s) * 20,
        estimateRisk: s => Math.min(1, ctx.registry.get('MineIron')!.estimateRisk(s) * share(s) +
          deepSurfaceAscentRisk(s) * foodReturnMissing(amount(s, 'food')) + deepIronRisk(s)), modelCost: true,
        progressCondition: (a, b) => ingotsMissing(b) < ingotsMissing(a)
      })
  }
}
/** Blaze rods and eyes: Nether tools, fire resistance, the fortress, crafting the eyes and leaving. */
function addBlazeStrategies(ctx: SpeedrunContext): void {
  const { eyes, nether, pearlsNeeded, rodsNeeded, toolsUnavailable, hpPrice, blazeAllowed, fireResHeld, blazeRisk, add, has, achieved } = ctx
  // W201 (w200-l25 s1@23..75м: 0 кирок, iron_ingot×7 + blackstone×303 + gold_ingot×10 → гейт gold>=8
  // заблокировал AcquireNetherTools на 52 мин!): если явно зафиксированы 0 взмахов кирки И есть материал головки (железо/камень >= 3),
  // разрешаем AcquireNetherTools даже при gold >= 8 (сохраняет intelligence-strategy.test.ts:24, где pick_swings не задан и нет головки).
  const zeroPickObservedWithHead = (s: WorldState) =>
    s.facts.nether_pick_swings?.status === 'known' && Number(s.facts.nether_pick_swings.value) === 0 &&
    (amount(s, 'iron') >= 3 || ((s.inventory?.cobblestone || 0) + (s.inventory?.blackstone || 0) + (s.inventory?.cobbled_deepslate || 0)) >= 3)
  add('AcquireNetherTools', 'netherTools', s => nether(s) &&
    (rodsNeeded(s) || pearlsNeeded(s) && knows(s, 'bastion') && !knows(s, 'bastions_exhausted')) && toolsUnavailable(s) && (hpPrice || s.health >= 12) &&
    !(knows(s, 'nether_portal') && s.health <= 4 && s.hunger <= 2 && amount(s, 'food') <= 0) &&
    (!(pearlsNeeded(s) && amount(s, 'gold') >= 8) || zeroPickObservedWithHead(s)),
    { facts: { nether_tools_ready: true, nether_pick_swings: 260 }, atLeast: { stone_tool: 1 } }, 180, achieved('nether_tools_ready'), 0.03,
    { timeoutMs: 300000, retryCondition: netherSupplyImproved })
  // Fire resistance is an option, not a gate: the planner buys it only when its trip (travel + 180 s + risk) costs less than the
  // risk it removes from GetBlazeRods (blazeRisk with vs without FR).
  add('AcquireFireResistance', 'bastionSupply', s => nether(s) && rodsNeeded(s) && !pearlsNeeded(s) && (hpPrice || s.health >= 12) && !fireResHeld(s) &&
    ((knows(s, 'bastion') && !knows(s, 'bastions_exhausted')) || amount(s, 'gold') >= 8),
    // 600 s: the measured trip (SC-1 06.10: 29 min with interruptions; s1c barter calls 4–10 min) rather than an ideal 180 s.
    { facts: { fire_resistance_count: 1 } }, 600,
    (_b, a) => knows(a, 'fire_resistance_active') || (a.facts.fire_resistance_count?.status === 'known' && Number(a.facts.fire_resistance_count.value) >= 1),
    0.04, { timeoutMs: 900000 })
  add('FindFortress', 'findFortress', s => nether(s) && blazeAllowed(s) && unknown(s, 'fortress') && rodsNeeded(s),
    { facts: { fortress: true } }, 90, (_b, a) => !unknown(a, 'fortress'), 0.04)
  const rodsTarget = Math.max(1, Math.ceil(eyes / 2))
  const rodsLeftShare = (s: WorldState) => {
    const haveRods = amount(s, 'rods') + Math.floor(amount(s, 'powder') / 2)
    return Math.max(0.15, Math.min(1, (rodsTarget - haveRods) / rodsTarget))
  }
  // W190 (w189-l25 s1@54м: 3/6 стержней на живом спавнере, hp=20, gold=1, бастион в 210 бл.):
  // при активном фарме у живого спавнера (факт blaze_farm_hot или уже >=2 стержней в крепости при hp>=14)
  // масштабируем риск на оставшуюся долю стержней и снимаем +240с штраф раннего боя, чтобы добить 3 -> 6 стержней на месте!
  const closeSpawnerLive = (s: WorldState) => knows(s, 'spawner') &&
    numberFact(s, 'spawner_distance', Infinity) <= 24 && s.health >= 12
  const hotBlazeFarm = (s: WorldState) =>
    (knows(s, 'blaze_farm_hot') || (closeSpawnerLive(s) && toolsUnavailable(s)) || (knows(s, 'fortress') && amount(s, 'rods') >= 2 && s.health >= 14)) &&
    rodsNeeded(s) && blazeAllowed(s) && amount(s, 'gold') < 8 && s.health >= 12
  add('GetBlazeRods', 'nether', s => nether(s) && blazeAllowed(s) && knows(s, 'fortress') && rodsNeeded(s),
    { atLeast: { rods: Math.ceil(eyes / 2) } }, 240, (_b, a) => amount(a, 'rods') * 2 + amount(a, 'powder') + amount(a, 'eyes') >= eyes, 0.06,
    { estimateRisk: s => hotBlazeFarm(s) ? Math.min(blazeRisk(s), Math.max(0.06, blazeRisk(s) * rodsLeftShare(s) * 0.4)) : blazeRisk(s),
      extraRisk: s => (hotBlazeFarm(s) ? Math.min(blazeRisk(s), Math.max(0.06, blazeRisk(s) * rodsLeftShare(s) * 0.4)) : blazeRisk(s)) - blazeRisk(s, 1),
      // W179 (w178-l25 s1): если GetBlazeRods без FR вышел сухим, получение FR или жемчуга в бастионе сразу открывает повтор!
      retryCondition: (failed, current) => (!fireResHeld(failed) && fireResHeld(current)) || amount(current, 'pearls') > amount(failed, 'pearls'),
      timeRetry: true })
  // W179 (w178-l25 s1@9..75м): когда крепость уже известна, но FR=0 и жемчуг ещё нужен (и бастионы не исчерпаны),
  // ценовая надбавка на ранний бой без FR направляет граф сначала в FindBastions → BastionBarter (жемчуг + FR),
  // а уже с FR или при горячем спавнере с прогрессом (hotBlazeFarm) — в GetBlazeRods без потери калибровки blazeRisk.
  surcharge(ctx.registry, 'GetBlazeRods',
    s => !fireResHeld(s) && !hotBlazeFarm(s) && pearlsNeeded(s) && !knows(s, 'bastions_exhausted') ? 240 * 20 : 0)
  add('CraftEyes', 'eyes', s => amount(s, 'eyes') < eyes && amount(s, 'pearls') >= eyes - amount(s, 'eyes') && amount(s, 'rods') * 2 + amount(s, 'powder') >= eyes - amount(s, 'eyes'),
    s => ({ resources: { pearls: -(eyes - amount(s, 'eyes')), rods: -Math.ceil(Math.max(0, eyes - amount(s, 'eyes') - amount(s, 'powder')) / 2) }, atLeast: { eyes } }), 10, has('eyes', eyes), 0)
  add('LeaveNether', 'leaveNether', s => nether(s) && amount(s, 'eyes') >= eyes, { dimension: 'overworld' }, 60, (_b, a) => a.dimension === 'overworld', 0.015)
  // Priced retreat home when stuck/low in Nether (W16-2 + W37: don't yank a healthy hp>=16, hunger>=14 bot home
  // solely for food=1, and price ReturnHomeForSupply with realistic round-trip overhead when healthy & non-starving).
  // W147/3 (r1/s4: кирки потеряны (0 взмахов) при blackstone×13 + палках + верстаке в рюкзаке → toolsUnavailable →
  // ReturnHomeForSupply → retrace через лаву → DIED при известном бастионе): потеря кирки — не «низкий запас», если
  // кирку крафтится из принесённого материала (blackstone/камень + палки/доски + верстак; blackstone = stone_tool_material
  // в 1.21.11). Пополнение на месте дешевле отступления домой к известному бастиону.
  const craftPickHere = (s: WorldState): boolean =>
    pickCraftable({ dimension: s.dimension, health: s.health, inventory: s.inventory, pickSwings: ctx.swings(s) })
  const lowSupplyHome = (s: WorldState) =>
    foodReturnNeeded(amount(s, 'food'), s.health, s.hunger) ||
    (toolsUnavailable(s) && !craftPickHere(s)) ||
    (ctx.swings(s) <= 60 && !craftPickHere(s)) ||
    s.health < 12
  // P3 (W150 r1/s3): повторные провалы goto домой (No path/ROUTE_BLOCKED, «из ямы вылез на 0») — граф не должен
  // повторять тот же отказ: тот же goto к тому же порталу при том же состоянии (livelock ходов 113–125 → смерть
  // Piglin у открытого тела). Повтор только при перемене состояния — сдвиг тела ≥8 бл., обновлённая память портала
  // или изменённый рюкзак (собранное снаряжение/еда/обсидиан): тогда фолбэк выполнения (локальный портал при
  // обсидиане / копка netherrack-штрека / укрытие — travel.ts returnFromNether + idle.ts) осмыслен, а не тот же пеший ход.
  const homeRetryChanged = (failed: WorldState, current: WorldState): boolean => {
    if (current.dimension !== failed.dimension) return true
    const fp = failed.position, cp = current.position
    if (!fp || !cp) return true
    if (Math.hypot(cp.x - fp.x, cp.y - fp.y, cp.z - fp.z) >= 8) return true
    // W191 (w190-l3 s1@69..128м): Fact.at меняется на каждом observe() — сравниваем только .value,
    // иначе ReturnHomeForSupply мгновенно снимает карантин и крутит 41k строк на одной клетке!
    if (JSON.stringify(failed.facts.portal_position?.value ?? null) !== JSON.stringify(current.facts.portal_position?.value ?? null)) return true
    return JSON.stringify(failed.inventory) !== JSON.stringify(current.inventory)
  }
  add('ReturnHomeForSupply', 'leaveNether', s => nether(s) && knows(s, 'nether_portal') &&
    lowSupplyHome(s) && (pearlsNeeded(s) || rodsNeeded(s)),
    s => {
      const portal = s.facts.portal_position
      return { dimension: 'overworld', position: portal?.status === 'known' && typeof portal.value === 'object' ? portal.value : null,
        facts: { portal: true, food_return_seconds: foodReturnNeeded(amount(s, 'food'), s.health, s.hunger)
          ? 2 * (90 + travelTicks(s, 'ReturnHomeForSupply') / 20) : 0 } }
    }, 90, (_b, a) => a.dimension === 'overworld', 0.03,
    { progressCondition: netherHomeProgress, timeoutApproachFact: 'nether_portal_position', retryCondition: homeRetryChanged,
      estimateCost: s => (90 + (s.health >= 14 && (amount(s, 'food') > 0 || s.hunger >= 12) ? 180 : 0)) * 20 + travelTicks(s, 'ReturnHomeForSupply') + doubtTicks(s, 'ReturnHomeForSupply'),
      extraRisk: s => (s.health >= 14 && (amount(s, 'food') > 0 || s.hunger >= 12) ? 0.04 : 0) })
}
/** The End: preparation, the stronghold, entry and the dragon. */
function addEndStrategies(ctx: SpeedrunContext): void {
  const { options, eyes, beds, ow, add, achieved } = ctx
  // ND_GRAPH_END_ORDER (graph sr27, по просьбе end): набор на дракона не пускает к крепости — не физика (sr27-end: PrepareEnd ×92,
  // 0 успехов, 35 «unreachable»). Набор — когда выгодно: с очами (раньше — кровати без них бой не начинается, end 8/10 с 5 кроватями)
  // или у найденного портала; не вышел — крепость не ждёт, набор снова у портала, до EnterEnd (его ворота end_ready остаются).
  const endOrder = process.env.ND_GRAPH_END_ORDER === '1'
  // Под землёй (y < 50) до найденного портала набор не начинается: шерсть, овцы и деревни — наверху, подъём на 60+ уровней от крепости
  // и обратно (end t-B −9170: у крепости на y −5 PrepareEnd ×50 «за едой не вышел на поверхность», 40 мин без поиска комнаты).
  const surfaceKit = (s: WorldState) => !endOrder || knows(s, 'end_portal') || !s.position || s.position.y >= 50
  add('PrepareEnd', 'endkit', s => ow(s) && (amount(s, 'eyes') >= eyes && surfaceKit(s) || (endOrder || options.endPrepPrice === true) && knows(s, 'end_portal')) && !knows(s, 'end_ready'),
    options.endPrepPrice ? { facts: { end_ready: true } } : { atLeast: { beds, water: 1, blocks: 128 }, facts: { end_ready: true } },
    120, achieved('end_ready'), 0.02, {
      ...(options.endPrepPrice ? { modelCost: true, estimateCost: (s: WorldState) => (endPrepOffers(s.inventory, beds)[0]?.cost ?? 0) * 20 } : {}),
      // A kit that failed on the way reopens at the found portal (new place: sheep, village, chests nearby).
      ...(endOrder ? { retryCondition: (failed: WorldState, current: WorldState) => !knows(failed, 'end_portal') && knows(current, 'end_portal') } : {}) })
  add('FindStronghold', 'stronghold', s => ow(s) && amount(s, 'eyes') >= eyes && (endOrder || knows(s, 'end_ready')) && !knows(s, 'end_portal'),
    { facts: { stronghold: true, end_portal: true } }, 300, achieved('end_portal'), 0.03)
  // Flexible End entry (Wave 17A / AGENTS.md 06.10): full dragon kit is priced (PrepareEnd 120s / 0.02 risk), not a permanent
  // deadlock gate once PrepareEnd is exhausted at the portal. Entering under-equipped pays a priced surcharge (> PrepareEnd)
  // so PrepareEnd is always preferred while available, but EnterEnd remains reachable whenever the bot can hurt the dragon.
  const gearPrice = process.env.ND_END_GEAR_PRICE !== '0'
  const hasInv = (s: WorldState, re: RegExp) => Object.entries(s.inventory).some(([k, v]) => v > 0 && re.test(k))
  const canHurtDragon = (s: WorldState) =>
    amount(s, 'beds') > 0 ||
    hasInv(s, /_bed$|_(sword|axe)$/) ||
    (hasInv(s, /^bow$/) && hasInv(s, /^(arrow|spectral_arrow|tipped_arrow)$/))
  add('EnterEnd', 'enterEnd',
    s => ow(s) && knows(s, 'end_portal') && (knows(s, 'end_ready') || (endOrder && gearPrice && canHurtDragon(s))),
    { dimension: 'the_end', resources: { eyes: -eyes } },
    30, (_b, a) => a.dimension === 'the_end', 0.01)
  surcharge(ctx.registry, 'EnterEnd',
    s => knows(s, 'end_ready') ? 0 : 450 * 20,
    s => knows(s, 'end_ready') ? 0 : 0.16)
  // S5c (COORD 01:20): 31 fights at 750 + precision window, keep_inventory=false — kills 25/31 = 0.81, deaths 2/31 (95 % bound 0.19),
  // platform→kill p50 ~200 s. Risk 0.12 between the point estimate and the bound.
  if (!options.dragonVariants) add('KillDragon', 'dragon', s => s.dimension === 'the_end' && !knows(s, 'dragon_dead'), { facts: { dragon_dead: true } }, 200, achieved('dragon_dead'), 0.12,
    { successChance: () => 0.8 })
  else {
    // Fork placeholder (prices to come from S5): one-cycle beds vs no beds. Bed numbers: dev-C ca3/xda1 18/21 wins, 0 deaths,
    // p50 144 s at 20 TPS with ≥4 beds; without crystals 13–14/20 (end-dragon.md). At 750 TPS S5 had 0/11 on 06.10 19:10–19:27
    // (s5-b2, s5-c1) while fixing tick timing: these chances are 20 TPS priors, not 750 TPS facts.
    add('KillDragonBeds', 'dragon', s => s.dimension === 'the_end' && !knows(s, 'dragon_dead') && amount(s, 'beds') >= 4,
      { facts: { dragon_dead: true } }, 144, achieved('dragon_dead'), 0.05,
      { version: 0, successChance: s => Math.min(0.9, 0.55 + 0.08 * amount(s, 'beds')), command: () => ({ skill: 'dragon', strategy: 'KillDragonBeds', params: { mode: 'beds' } }) })
    add('KillDragonMelee', 'dragon', s => s.dimension === 'the_end' && !knows(s, 'dragon_dead'),
      { facts: { dragon_dead: true } }, 420, achieved('dragon_dead'), 0.2,
      { version: 0, successChance: () => 0.5, command: () => ({ skill: 'dragon', strategy: 'KillDragonMelee', params: { mode: 'melee' } }) })
  }
}
/** State-specific surcharge kept outside the telemetry blend (as travel is): applyCosts replaces only the prior part. */
function surcharge(registry: StrategyRegistry, id: string, ticks: (s: WorldState) => number, risk: (s: WorldState) => number = () => 0): void {
  const strategy = registry.get(id)
  if (!strategy) return
  const cost = strategy.estimateCost, travel = strategy.travelTicks, danger = strategy.estimateRisk, extra = strategy.extraRisk
  strategy.estimateCost = s => cost(s) + ticks(s)
  strategy.travelTicks = s => (travel?.(s) ?? 0) + ticks(s)
  strategy.estimateRisk = s => Math.min(1, danger(s) + risk(s))
  strategy.extraRisk = s => (extra?.(s) ?? 0) + risk(s)
}
/** Graph prices instead of gates (stream graph, sr27); every part is behind its ND_GRAPH_* flag. */
function addGraphPrices(ctx: SpeedrunContext): void {
  const { registry, toolsPrice, toolsUnavailable, swings, pearlsNeeded, rodsNeeded } = ctx
  const closeKnownSpawner = (s: WorldState) => knows(s, 'spawner') &&
    numberFact(s, 'spawner_distance', Infinity) <= 24 && s.health >= 12
  const chestRoute = (s: WorldState) => pearlsNeeded(s) && knows(s, 'bastion') && !knows(s, 'bastions_exhausted') &&
    knows(s, 'bastion_chest_tools_ready')
  // Поиск материала уводит от уже замеченных сундуков. Обратный путь входит в цену этого порядка действий.
  surcharge(registry, 'AcquireNetherTools', s => chestRoute(s) ? 45 * 20 : 0)
  if (toolsPrice) {
    // Worn tools: the stage may still try one resupply (≤ 240 s, AcquireNetherTools prior 180 s) and digs cover with fewer swings —
    // in proportion to the shortfall below the 260-swing reserve. The real entry kit arrives with ~210–250 swings (sr27 logs:
    // «инструменты Ада: 250/260, дерево 0/4» → stem hunt across the Nether, 3 deaths in 31 attempts): a small shortfall is
    // a small price, a large one keeps a possible resupply first, and a failed resupply no longer blocks rods.
    const short = (s: WorldState) => toolsUnavailable(s) ? Math.max(0, Math.min(1, (260 - swings(s)) / 260)) : 0
    const debt = (s: WorldState) => short(s) * 180 * 20
    const debtRisk = (s: WorldState) => short(s) * 0.04
    for (const id of ['FindFortress', 'FindBastions']) surcharge(registry, id, debt, debtRisk)
    // W193 (w192-l25 s2@25м): в <=24 бл. от живого спавнера стержни добываются мечом — штраф «нет кирки» не применяется.
    surcharge(registry, 'GetBlazeRods', s => closeKnownSpawner(s) ? 0 : debt(s), s => closeKnownSpawner(s) ? 0 : debtRisk(s))
    surcharge(registry, 'BastionBarter', s => chestRoute(s) ? 0 : debt(s), s => chestRoute(s) ? 0 : debtRisk(s))
    // The resupply itself costs what it must fetch (sr27-graph-B slot 22: 190/260, one stick, no stems in sight — five blind stem
    // hunts in a second; AcquireNetherTools telemetry 2 of 31 succeeded, its 6 s median is fast failures): a carried recipe —
    // a craft; stems seen within 200 blocks (fact nether_wood_seen) — a walk; otherwise a blind search that rarely pays.
    const tools = registry.get('AcquireNetherTools')
    if (tools) {
      tools.modelCost = true
      tools.estimateCost = s => {
        const ns = { dimension: s.dimension, health: s.health, inventory: s.inventory, pickSwings: swings(s) }
        // RecoverNetherWood predicts planks without inventing a tree species in the observed inventory.
        const planks = woodPlanks(s)
        return 20 * (pickCraftable(ns, planks) ? 15
          : hasWoodForNetherPick(ns, planks) ? 45
            : knows(s, 'nether_wood_seen') ? 120 : 600)
      }
    }
  }
  // W193 (w192-l25 s2@25м): после tools.estimateCost — стоя в <=24 бл. от живого спавнера без кирки с едой и хп>=12,
  // выгоднее сначала добить стержни мечом, чем уходить от спавнера за стеблями на каменную кирку.
  surcharge(registry, 'AcquireNetherTools',
    s => closeKnownSpawner(s) && rodsNeeded(s) && amount(s, 'food') >= 2 ? 240 * 20 : 0)
  // W28 + W30 (w27-l3-fullrun slot-1@16m, w29-l25-ne-run slot-1,2,4): realistic OW round-trip surcharge on
  // ReturnHomeForSupply when healthy & fed (hp>=12 && food>=2), plus a no-pickaxe Nether trek surcharge when
  // 0 pickaxes and >40 bl. from the portal (bare-hand trek through basalt/blackstone hits NO_PATH), so local
  // AcquireNetherTools is always attempted before abandoning a bastion, while starving/low-HP retreats stay instant.
  const noPickFarPortal = (s: WorldState): boolean => {
    if (s.dimension !== 'the_nether' || s.health < 12 || amount(s, 'food') < 2) return false
    const hasPick = swings(s) > 0 || amount(s, 'stone_tool') > 0 || amount(s, 'iron_pick') > 0 || amount(s, 'diamond_pick') > 0
    if (hasPick) return false
    const at = s.facts.nether_portal_position
    if (!s.position || at?.status !== 'known' || !at.value || typeof at.value !== 'object') return false
    const p = at.value as { x: number; z: number }
    return Math.hypot(p.x - s.position.x, p.z - s.position.z) > 40
  }
  // W77 (w76-l3 s4@77..132м, AGENTS.md гибкость): при полном хп (>=16), сытости (>=14) и рабочей цели в Аду
  // (бастион, золото >=8 или крепость с FR) не срываться в 45-минутный ReturnHomeForSupply лишь из-за food<2, пока есть кирка.
  const healthyActiveNether = (s: WorldState): boolean =>
    s.dimension === 'the_nether' && s.health >= 16 && s.hunger >= 14 && amount(s, 'food') < 2 &&
    (swings(s) > 60 || amount(s, 'iron_pick') > 0 || amount(s, 'diamond_pick') > 0) &&
    ((knows(s, 'bastion') && !knows(s, 'bastions_exhausted')) || amount(s, 'gold') >= 8 || (knows(s, 'fortress') && ctx.fireResHeld(s)))
  // W158: один чистый ценовой штраф на ReturnHomeForSupply без наслоения abandonKnownBastion/extractionPending,
  // чтобы не запирать бота без еды или кирки в Аду.
  surcharge(registry, 'ReturnHomeForSupply',
    s => (s.health >= 12 && amount(s, 'food') >= 2 ? (knows(s, 'bastion') && !knows(s, 'bastions_exhausted') ? 480 : 360) * 20 : 0) +
      (healthyActiveNether(s) ? 360 * 20 : 0) +
      (noPickFarPortal(s) ? 240 * 20 : 0),
    s => (s.health >= 12 && amount(s, 'food') >= 2 ? 0.06 : 0) + (healthyActiveNether(s) ? 0.05 : 0) + (noPickFarPortal(s) ? 0.05 : 0))
  // W7-1a / W13-1a: on by default (opt-out with ND_GRAPH_SEARCH_RETURN=0): wandering away from a seen, still-needed site
  // (e.g. a visible Bastion) must pay both return-walk ticks and detour exposure risk so the planner works the found site first.
  if (process.env.ND_GRAPH_SEARCH_RETURN !== '0') {
    // A search walks away from a seen, still-needed site: the way back is part of its price (half the search, radial wander).
    const frSkipPendingBastion = (s: WorldState) => ctx.fireResHeld(s) && amount(s, 'gold') < 8 &&
      (knows(s, 'fortress') || amount(s, 'pearls') + amount(s, 'eyes') >= 6 ||
        numberFact(s, 'bastion_traded', 0) > 0 || numberFact(s, 'bastion_gold_dug', 0) > 0)
    const pending = (s: WorldState, kind: 'bastion' | 'fortress') => kind === 'bastion'
      ? pearlsNeeded(s) && knows(s, 'bastion') && !knows(s, 'bastions_exhausted') && !frSkipPendingBastion(s)
      : rodsNeeded(s) && knows(s, 'fortress') && (ctx.fireResHeld(s) || !pearlsNeeded(s))
    surcharge(registry, 'FindFortress', s => pending(s, 'bastion') ? 45 * 20 : 0, s => pending(s, 'bastion') ? 0.04 : 0)
    surcharge(registry, 'FindBastions', s => pending(s, 'fortress') ? 45 * 20 : 0)
  }
  // W13-1a / W16-2: searching deeper into the Nether with 0 pickaxes, <=60 swings (without a locally craftable pick),
  // or starving (food===0 && hunger<=10) carries severe time & death risk so ReturnHomeForSupply / AcquireNetherTools
  // triggers proactively BEFORE the bot is stranded 145 bl. from the portal.
  const noNetherPick = (s: WorldState) => ctx.nether(s) && toolsUnavailable(s) && swings(s) <= 0 &&
    amount(s, 'stone_tool') <= 0 && amount(s, 'iron_pick') <= 0 && amount(s, 'diamond_pick') <= 0
  const lowNetherPick = (s: WorldState) => ctx.nether(s) && knows(s, 'nether_portal') && swings(s) <= 60 &&
    !pickCraftable({ dimension: s.dimension, health: s.health, inventory: s.inventory, pickSwings: swings(s) })
  const starvingNether = (s: WorldState) => ctx.nether(s) && knows(s, 'nether_portal') && amount(s, 'food') <= 0 && s.hunger <= 10
  for (const id of ['FindFortress', 'FindBastions']) {
    surcharge(registry, id,
      s => (noNetherPick(s) ? 900 * 20 : lowNetherPick(s) ? 450 * 20 : 0) + (starvingNether(s) ? 500 * 20 : 0),
      s => (noNetherPick(s) ? 0.25 : lowNetherPick(s) ? 0.14 : 0) + (starvingNether(s) ? 0.16 : 0))
  }
}
/** ND_GRAPH2_BEDS (поток graph2 sr27, выкл.): кровати на дракона (без них бой не начинается; 5 кроватей = 15 шерсти) — по пути.
 *  Овцы на виду: убить сейчас ≈ BED_SHEEP_S на овцу + крафт 8 с на кровать; набор перед Краем (PrepareEnd) платит за каждую
 *  недостающую кровать отдельным поиском — BED_LATER_S. Овцы на виду — факт момента: любой другой шаг уводит от них
 *  (sheep_seen → 0 в модели), поэтому «по пути» значит «сейчас или никогда». Деревня (заход за железом) берёт и кровати. */
// ponytail: 10 с на овцу и 75 с на кровать позже — приоры (у овец стада 2–4 в 20 бл.; endkit sr27-end — 0 собранных из 92), калибровать по телеметрии bedsNear.
const BED_SHEEP_S = 10, BED_LATER_S = 75
function addGraph2Beds(ctx: SpeedrunContext): void {
  if (process.env.ND_GRAPH2_BEDS !== '1') return
  const { registry, beds, ow, add } = ctx
  // Ресурс wool (environments/mineflayer при флаге) — в ключе состояния планировщика; инвентарь в ключ не входит.
  const wool = (s: WorldState) => amount(s, 'wool')
  const sheep = (s: WorldState) => numberFact(s, 'sheep_seen', 0)
  // Шерсть в рюкзаке — уже кровать (крафт 8 с — у набора, PrepareEnd); недостача — то, что придётся искать потом.
  const missing = (s: WorldState) => Math.max(0, beds - amount(s, 'beds') - Math.floor(wool(s) / 3))
  const kills = (s: WorldState) => Math.min(sheep(s), 3 * missing(s))
  add('CollectBedsNear', 'bedsNear', s => ow(s) && !knows(s, 'end_ready') && !knows(s, 'night') && missing(s) >= 1 &&
    Math.floor((wool(s) + kills(s)) / 3) > Math.floor(wool(s) / 3),
    s => ({ resources: { wool: kills(s) }, facts: { sheep_seen: 0 } }),
    0, (before, after) => wool(after) > wool(before), 0.003, {
      estimateCost: s => 20 * kills(s) * BED_SHEEP_S, modelCost: true,
      command: s => ({ skill: 'bedsNear', strategy: 'CollectBedsNear', params: { wool: wool(s) + kills(s) } }) })
  surcharge(registry, 'PrepareEnd', s => missing(s) * BED_LATER_S * 20)
  // Заход в деревню за железом: кровати в домах (1–2 на дом) — взять тут же, а не отдельным походом перед Краем.
  const village = registry.get('VillageIron')
  for (const strategy of registry.all()) {
    if (strategy.id === 'CollectBedsNear') continue
    const effects = strategy.expectedEffects
    strategy.expectedEffects = s => {
      const e = typeof effects === 'function' ? effects(s) : effects
      const bedsHere = strategy === village ? { resources: { ...e.resources, beds: Math.min(missing(s), 2) } } : {}
      return sheep(s) > 0 ? { ...e, ...bedsHere, facts: { ...e.facts, sheep_seen: 0 } } : { ...e, ...bedsHere }
    }
  }
}
export function speedrunRegistry(options: SpeedrunOptions = {}): StrategyRegistry {
  const ctx = speedrunContext(options)
  const { registry } = ctx
  addOverworldBasics(ctx)
  addIronStrategies(ctx)
  addPortalStrategies(ctx)
  addPearlStrategies(ctx)
  addBlazeStrategies(ctx)
  addEndStrategies(ctx)
  addGraphPrices(ctx)
  addGraph2Beds(ctx)
  if (options.costs) applyCosts(registry, options.costs)
  return registry
}
export const dragonGoal = (state: WorldState): boolean => knows(state, 'dragon_dead')

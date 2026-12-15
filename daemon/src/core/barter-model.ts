// Barter economics for Java 1.21.11 piglin bartering. Pure functions, no Minecraft.
// Table: data/minecraft/loot_table/gameplay/piglin_bartering.json from the 1.21.11 server jar (farm/server-*/cache/
// mojang_1.21.11.jar → META-INF/versions/1.21.11/server-1.21.11.jar), one roll per ingot, total weight 469,
// set_count uniform = integer uniform inclusive. Barter outcomes are never predicted from the world RNG sequence.

export interface BarterEntry { item: string; weight: number; min: number; max: number }
export const BARTER_TABLE: readonly BarterEntry[] = [
  { item: 'enchanted_book', weight: 5, min: 1, max: 1 }, { item: 'iron_boots', weight: 8, min: 1, max: 1 },
  { item: 'fire_resistance_potion', weight: 8, min: 1, max: 1 }, { item: 'fire_resistance_splash_potion', weight: 8, min: 1, max: 1 },
  { item: 'water_potion', weight: 10, min: 1, max: 1 }, { item: 'iron_nugget', weight: 10, min: 10, max: 36 },
  { item: 'ender_pearl', weight: 10, min: 2, max: 4 }, { item: 'dried_ghast', weight: 10, min: 1, max: 1 },
  { item: 'string', weight: 20, min: 3, max: 9 }, { item: 'quartz', weight: 20, min: 5, max: 12 },
  { item: 'obsidian', weight: 40, min: 1, max: 1 }, { item: 'crying_obsidian', weight: 40, min: 1, max: 3 },
  { item: 'fire_charge', weight: 40, min: 1, max: 1 }, { item: 'leather', weight: 40, min: 2, max: 4 },
  { item: 'soul_sand', weight: 40, min: 2, max: 8 }, { item: 'nether_brick', weight: 40, min: 2, max: 8 },
  { item: 'spectral_arrow', weight: 40, min: 6, max: 12 }, { item: 'gravel', weight: 40, min: 8, max: 16 },
  { item: 'blackstone', weight: 40, min: 8, max: 16 }
]
export const BARTER_WEIGHT = BARTER_TABLE.reduce((sum, entry) => sum + entry.weight, 0)
/** W149/3: ingots in one housing bastion (walls + chests, ~17 gold blocks × 9). The KNOWN-SITE expectation
 *  for a found-but-unsurveyed bastion; a gold block is 9 ingots at once (no smelting), so it is priced with
 *  the block mining rate, not the ore rate. Same number as core/speedrun.ts BASTION_GOLD (barter-piglins.md 4.2). */
export const KNOWN_SITE_GOLD = 153
export const SITE_SURVEY_SECONDS = 45
type Location = { x: number; y?: number; z: number }
/** Same travel estimate for the graph and its live executor. */
export function siteTravelSeconds(from?: Location | null, to?: Location | null): number {
  if (!from || !to) return 0
  const distance = Math.hypot(to.x - from.x, (to.y ?? 64) - (from.y ?? 64), to.z - from.z)
  return Number.isFinite(distance) ? distance / 2.5 : 0
}
/** W149/3: universal Nether gold ore is NOT a block — ore → raw_gold → 1 ingot per smelt. Furnace smelt time
 *  is 10 s/item (containers/fuel.ts KINDS furnace ms=10000, jar 1.21.11); the ore price carries that smelt
 *  cost, which is why ore honestly loses to the known site (blocks, no smelting). */
export const ORE_SMELT_SECONDS_PER_INGOT = 10
/** Goods the speedrun counts; fire_resistance joins the drinkable and splash potions. */
export type Good = 'ender_pearl' | 'fire_resistance' | 'obsidian' | 'string' | 'crying_obsidian' | 'fire_charge'
const entriesOf = (good: Good) => BARTER_TABLE.filter(entry => good === 'fire_resistance' ? /^fire_resistance_/.test(entry.item) : entry.item === good)

/** P(one ingot yields exactly c of the good and the stack reaches the bag), c = 1..max; index 0 unused. */
export function perIngot(good: Good, delivery = 1): number[] {
  const q = Math.max(0, Math.min(1, delivery))
  const out: number[] = []
  for (const entry of entriesOf(good)) for (let c = entry.min; c <= entry.max; c++) out[c] = (out[c] ?? 0) + entry.weight / BARTER_WEIGHT / (entry.max - entry.min + 1) * q
  return Array.from(out, value => value ?? 0)
}
/** Mean count of the good per ingot after delivery losses (pearl: 10/469·3·q ≈ 0.064·q). */
export const meanPerIngot = (good: Good, delivery = 1): number => perIngot(good, delivery).reduce((sum, p, c) => sum + p * c, 0)

/** Joint progress over capped counts of several goods, stepped one ingot at a time (goods are exclusive per roll). */
export class BarterProgress {
  readonly goods: Good[]
  readonly caps: number[]
  private readonly rows: Array<Array<[number, number]>>
  private dist: Float64Array
  ingots = 0
  constructor(needs: Partial<Record<Good, number>>, delivery = 1) {
    const entries = (Object.entries(needs) as Array<[Good, number]>).filter(([, need]) => need > 0)
    this.goods = entries.map(([good]) => good)
    this.caps = entries.map(([, need]) => Math.ceil(need))
    this.rows = this.goods.map(good => perIngot(good, delivery).map((p, c) => [c, p] as [number, number]).filter(([, p]) => p > 0))
    this.dist = new Float64Array(this.caps.reduce((size, cap) => size * (cap + 1), 1))
    this.dist[0] = 1
  }
  private index(counts: number[]): number { return counts.reduce((index, count, i) => index * (this.caps[i]! + 1) + count, 0) }
  private counts(index: number): number[] {
    const out = new Array<number>(this.caps.length)
    for (let i = this.caps.length - 1; i >= 0; i--) { out[i] = index % (this.caps[i]! + 1); index = Math.floor(index / (this.caps[i]! + 1)) }
    return out
  }
  step(): void {
    const next = new Float64Array(this.dist.length)
    const stay = 1 - this.rows.reduce((sum, row) => sum + row.reduce((s, [, p]) => s + p, 0), 0)
    for (let index = 0; index < this.dist.length; index++) {
      const mass = this.dist[index]!
      if (!mass) continue
      next[index] += mass * stay
      const counts = this.counts(index)
      this.rows.forEach((row, i) => {
        for (const [c, p] of row) {
          const moved = counts.slice(); moved[i] = Math.min(this.caps[i]!, moved[i]! + c)
          next[this.index(moved)] += mass * p
        }
      })
    }
    this.dist = next
    this.ingots++
  }
  /** P(every need met). */
  done(): number { return this.dist[this.dist.length - 1]! }
  /** Distribution of one good's capped count: [P(0), …, P(≥cap)]. */
  marginal(good: Good): number[] {
    const g = this.goods.indexOf(good)
    const out = new Array<number>((this.caps[g] ?? 0) + 1).fill(0)
    if (g < 0) { out[0] = 1; return out }
    for (let index = 0; index < this.dist.length; index++) if (this.dist[index]) out[this.counts(index)[g]!]! += this.dist[index]!
    return out
  }
}
/** P(all needs met | n ingots, delivery q). Matches barter-flow pearlChance for pearls alone. */
export function chanceAll(ingots: number, needs: Partial<Record<Good, number>>, delivery = 1): number {
  const progress = new BarterProgress(needs, delivery)
  for (let n = 0; n < Math.max(0, Math.floor(ingots)); n++) progress.step()
  return progress.goods.length ? progress.done() : 1
}
/** E[ingots until every need is met] = Σ_n P(not yet met after n). */
export function expectedIngots(needs: Partial<Record<Good, number>>, delivery = 1, limit = 6000): number {
  const progress = new BarterProgress(needs, delivery)
  if (!progress.goods.length) return 0
  let expected = 0
  while (progress.ingots < limit) {
    const left = 1 - progress.done()
    if (left < 1e-9) break
    expected += left
    progress.step()
  }
  return expected
}
/** Smallest n with P(all met | n) ≥ confidence (limit if unreachable). */
export function ingotsFor(needs: Partial<Record<Good, number>>, confidence: number, delivery = 1, limit = 6000): number {
  const progress = new BarterProgress(needs, delivery)
  if (!progress.goods.length) return 0
  while (progress.ingots < limit && progress.done() < confidence) progress.step()
  return progress.ingots
}
/** Delivery q̂ = posterior mean of Beta(8.5, 1.5) (prior ≈ 0.85) after this run's throws. */
export function deliveryEstimate(delivered: number, thrown: number): number {
  const d = Math.max(0, delivered), t = Math.max(d, thrown)
  return (8.5 + d) / (10 + t)
}

export interface BarterTiming {
  /** Game seconds per mined gold ingot (blocks × 9), sealed tunnel included. */
  mineSecondsPerIngot: number
  /** Game seconds per traded ingot (limited by piglins at the mouth). */
  tradeSecondsPerIngot: number
  /** One mine → trade switch: piglin anger 33 s + pit build/exit. */
  switchSeconds: number
}
/** Measured defaults (barter-piglins.md 4.4): trade 144 ingots / 334 s; sealed mining 1.8–3.9 s/ingot; switch ≈ 60 s. */
export const DEFAULT_TIMING: BarterTiming = { mineSecondsPerIngot: 2.5, tradeSecondsPerIngot: 2.4, switchSeconds: 60 }
/** Shrink observed rates toward the prior with 27 ingots (3 blocks) and 2 switches of prior weight. */
export function learnTiming(prior: BarterTiming, seen: { minedIngots?: number; mineSeconds?: number; tradedIngots?: number; tradeSeconds?: number; switches?: number; switchSeconds?: number }): BarterTiming {
  const blend = (rate: number, weight: number, units = 0, seconds = 0) => units > 0 && seconds >= 0 ? (rate * weight + seconds) / (weight + units) : rate
  return { mineSecondsPerIngot: blend(prior.mineSecondsPerIngot, 27, seen.minedIngots, seen.mineSeconds),
    tradeSecondsPerIngot: blend(prior.tradeSecondsPerIngot, 27, seen.tradedIngots, seen.tradeSeconds),
    switchSeconds: blend(prior.switchSeconds, 2, seen.switches, seen.switchSeconds) }
}

export interface BarterSite { /** Minable ingots left (gold blocks × 9). */ gold: number; /** Game seconds to get there and dig in. */ travelSeconds: number }
export interface BarterState {
  /** Pearls plus eyes already held. */
  pearls: number
  /** Hard need: empty frames from the world copy when known, else the campaign default. */
  required: number
  /** Optional spare pearls (throws, triangulation) and the game seconds each one is worth. */
  spare?: { count: number; valueSeconds: number }
  /** Ingots carried (blocks × 9): already paid for. */
  gold: number
  /** The current bastion; null when not at one. */
  here: BarterSite | null
  /** Other known bastions with travel from here. */
  next?: BarterSite[]
  /** q̂: share of loot stacks that reach the bag. */
  delivery: number
  timing: BarterTiming
  /** Enderman hunting rate (game s per pearl); undefined when not allowed yet. */
  endermenSecondsPerPearl?: number
  /** Time to find/reach a trader, separate from the rate once trading. A missed approach keeps the gold. */
  trader?: { setupSeconds: number; reach?: number }
  /** Secondary goods with marginal value in game seconds (trade or mine for them only when it pays). */
  wants?: Partial<Record<Exclude<Good, 'ender_pearl'>, { have: number; want: number; valueSeconds: number }>>
  /** Cost of ending without enough pearls (run lost). */
  failSeconds?: number
  /** W147/2: a bastion found by position but NOT yet surveyed (gold/chest unknown) the bot can go work —
   *  approach + survey priced, not assumed empty. W149/3: `siteGold` is the KNOWN SITE's own gold (housing
   *  bastion walls/chests, ingots; a gold block = 9 ingots at once, no smelting) and `reach` discounts P(reach)
   *  by the honest survey. Without `siteGold` it prices as universal Nether gold ore (ore → raw_gold, smelted),
   *  the slower, less visible fallback. */
  unsurveyed?: { travelSeconds: number; surveySeconds: number; siteGold?: number; reach?: number }
}
export type BarterAction = 'trade' | 'mine' | 'move' | 'endermen' | 'stop'
export interface BarterOption {
  action: BarterAction
  /** Time and success probability for the whole plan, including conditional fallbacks. */
  eSeconds: number
  pReach: number
  batch: number
  site?: number
  /** First action only, excluding any later source of pearls. */
  firstSeconds?: number
  pBatch?: number
  pProgress?: number
}
export interface BarterDecision extends BarterOption { why: string; deficit: number; options: BarterOption[] }

/** Every alternative sees the same loot stream. Store its capped distribution once per supply size.
 *  For any remaining deficit d the tail P(X_n < d) prices the next roll and each prepaid mining batch. */
function pearlStream(deficit: number, delivery: number) {
  const progress = new BarterProgress({ ender_pearl: deficit }, delivery)
  const rows = [progress.marginal('ender_pearl')]
  const expected = [new Float64Array(deficit + 1)]
  const at = (n: number) => {
    while (progress.ingots < n) {
      const prev = rows[progress.ingots]!, used = expected[progress.ingots]!.slice()
      let left = 0
      for (let d = 1; d <= deficit; d++) {
        left += prev[d - 1]!
        used[d] += left
      }
      expected.push(used)
      progress.step()
      rows.push(progress.marginal('ender_pearl'))
    }
    return rows[n]!
  }
  return {
    at,
    used(n: number, need: number) { at(n); return expected[n]![need]! },
    remaining(n: number, need: number) { return at(n).slice(0, need).reduce((sum, p) => sum + p, 0) }
  }
}
/** One economic step of bartering: trade, mine (batch), move to another bastion, hunt endermen, or stop. */
export function barterPlan(s: BarterState): BarterDecision {
  const t = s.timing
  const deficit = Math.max(0, Math.ceil(s.required - s.pearls))
  const failSeconds = s.failSeconds ?? 3600
  const spareLeft = s.spare ? Math.max(0, s.spare.count - Math.max(0, s.pearls - s.required)) : 0
  // Marginal value of one more ingot of loot once the required pearls are held, in game seconds.
  const pearlValue = spareLeft > 0 ? s.spare!.valueSeconds : 0
  const secondary = Object.entries(s.wants ?? {}).reduce((sum, [good, want]) => want && want.have < want.want ? sum + meanPerIngot(good as Good, s.delivery) * want.valueSeconds : sum, 0)
  const ingotValue = meanPerIngot('ender_pearl', s.delivery) * pearlValue + secondary
  if (deficit === 0) {
    if (s.gold > 0 && ingotValue >= t.tradeSecondsPerIngot) return { action: 'trade', batch: s.gold, eSeconds: s.gold * t.tradeSecondsPerIngot, pReach: 1, deficit,
      options: [], why: `loot value ${ingotValue.toFixed(1)} s per ingot ≥ trade ${t.tradeSecondsPerIngot.toFixed(1)} s` }
    const mineValue = ingotValue - t.tradeSecondsPerIngot - t.mineSecondsPerIngot
    if (s.gold <= 0 && s.here && s.here.gold > 0 && mineValue > 0) {
      const batch = Math.min(Math.ceil(s.here.gold / 9) * 9, 27)
      if (mineValue * batch > t.switchSeconds) return { action: 'mine', batch, eSeconds: batch * (t.mineSecondsPerIngot + t.tradeSecondsPerIngot) + t.switchSeconds,
        pReach: 1, deficit, options: [], why: `secondary loot ${ingotValue.toFixed(1)} s per ingot pays for mining` }
    }
    return { action: 'stop', batch: 0, eSeconds: 0, pReach: 1, deficit, options: [], why: 'required pearls held; more loot is worth less than the time' }
  }
  // Compare expected losses at the game's tick resolution. Equal plans keep the earlier trade
  // instead of letting floating-point differences in the same loot distribution choose a detour.
  const loss = (o: BarterOption) => Math.round((o.eSeconds + (1 - o.pReach) * failSeconds) * 20) / 20
  // A failed plan incurs the penalty once, in loss(), never again as elapsed time.
  const failed: BarterOption = { action: 'stop', batch: 0, eSeconds: 0, pReach: 0 }
  const cheapest = (options: BarterOption[]) => options.sort((a, b) => loss(a) - loss(b))[0] ?? failed
  const hunt = (need: number): BarterOption[] => s.endermenSecondsPerPearl === undefined ? [] :
    [{ action: 'endermen', batch: 0, eSeconds: need * s.endermenSecondsPerPearl, pReach: 1 }]
  const stream = pearlStream(deficit, s.delivery)
  const carried = Math.max(0, Math.floor(s.gold))
  const u = s.unsurveyed
  const ore = !s.here?.gold && u && !u.siteGold
  const local = s.here?.gold ? s.here : u ? {
    gold: u.siteGold ?? Math.ceil(expectedIngots({ ender_pearl: deficit }, s.delivery, 600)),
    travelSeconds: u.travelSeconds + u.surveySeconds
  } : null
  const price = (need: number, held: number, site: BarterSite, action: 'trade' | 'mine' | 'move',
    fallback: (left: number) => BarterOption, reach = 1, missed = failed): BarterOption => {
    const supply = Math.max(0, Math.floor(site.gold))
    const total = held + supply
    const mineCost = t.mineSecondsPerIngot + (action === 'mine' && ore ? ORE_SMELT_SECONDS_PER_INGOT : 0)
    // B* balances switch time against gold mined before seeing the first result. Each batch
    // must be paid for up front, even if a single roll from the carried stack would have sufficed.
    const batchSize = (target: number, stock: number) => {
      const expectedMined = stream.used(stock + supply, target) - stream.used(stock, target)
      const raw = Math.sqrt(2 * t.switchSeconds * expectedMined / Math.max(0.1, mineCost))
      return Math.min(supply, Math.max(9, Math.ceil(raw / 9) * 9))
    }
    const mineSeconds = (batch: number) => {
      let seconds = 0
      for (let n = 0; n < supply; n += batch) {
        const cost = Math.min(batch, supply - n) * mineCost + t.switchSeconds
        seconds += cost * (n ? stream.remaining(held + n, need) : 1)
      }
      return seconds
    }
    // Observing a trade can never force a worse batch. Keep the original one when rounding B*
    // up to a whole block would increase cost at the new deficit.
    const original = batchSize(deficit, carried)
    let batch = batchSize(need, held)
    if (original !== batch && mineSeconds(original) < mineSeconds(batch)) batch = original
    const first = held + batch
    let seconds = stream.used(total, need) * t.tradeSecondsPerIngot + mineSeconds(batch)
    let p = 1
    const counts = stream.at(total)
    for (let k = 0; k < need; k++) {
      const mass = counts[k]!
      if (!mass) continue
      const next = fallback(need - k)
      seconds += mass * next.eSeconds
      p -= mass * (1 - next.pReach)
    }
    const access = Math.max(0, Math.min(1, reach))
    const setup = site.travelSeconds + (action === 'move' ? t.switchSeconds : 0)
    return { action, batch: action === 'trade' ? held : batch,
      eSeconds: setup + access * seconds + (1 - access) * missed.eSeconds,
      pReach: access * Math.max(0, p) + (1 - access) * missed.pReach,
      firstSeconds: setup + access * (stream.used(first, need) * t.tradeSecondsPerIngot +
        (batch ? batch * mineCost + t.switchSeconds : 0)),
      pBatch: access * stream.at(first).slice(need).reduce((sum, p) => sum + p, 0),
      pProgress: access * Math.max(0, 1 - stream.at(first)[0]!) }
  }
  const outside = (need: number, held: number) => [
    ...hunt(need),
    ...(s.next ?? []).map((site, index) => ({
      ...price(need, held, site, 'move', left => hunt(left)[0] ?? failed), site: index
    }))
  ]
  const later = new Map<number, BarterOption>()
  const afterHere = (need: number) => {
    if (!later.has(need)) later.set(need, cheapest(outside(need, 0)))
    return later.get(need)!
  }
  const alternatives = (need: number, held: number) => {
    const options = outside(need, held)
    if (local && local.gold > 0) {
      const reach = s.here?.gold ? 1 : u?.reach ?? 1
      options.push(price(need, held, local, 'mine', afterHere, reach, cheapest(options)))
    }
    return options
  }
  const options = alternatives(deficit, carried)
  if (carried) {
    // A trade can still use the same bastion afterwards, but only for the actual residual deficit.
    // If no trader is reached, the original alternatives still have the carried gold.
    // A caller already at the trading site has paid the switch on its preceding mine action.
    const setup = s.trader?.setupSeconds ?? (s.here ? 0 : t.switchSeconds)
    const trade = price(deficit, carried, { gold: 0, travelSeconds: setup },
      'trade', left => cheapest(alternatives(left, 0)), s.trader?.reach, cheapest(options))
    options.unshift(trade)
  }
  const best = options.slice().sort((a, b) => loss(a) - loss(b))[0]
  if (!best) return { ...failed, deficit, options, why: `pearls short by ${deficit} and no gold, bastion or endermen left` }
  return { ...best, deficit, options,
    why: `${best.action}, expected loss ${Math.round(loss(best))} s` }
}

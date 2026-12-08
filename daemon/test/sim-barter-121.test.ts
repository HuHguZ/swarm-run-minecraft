'use strict'
// Offline Monte-Carlo simulator for Java 1.21.11 Piglin bartering (469-weight loot table)
// and bastion -> 2nd bastion -> endermen switching thresholds in daemon/src/core/barter-model.ts.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  BARTER_TABLE,
  BARTER_WEIGHT,
  DEFAULT_TIMING,
  barterPlan,
  chanceAll,
  deliveryEstimate,
  expectedIngots,
  ingotsFor,
  meanPerIngot,
  type BarterState
} from '../src/core/barter-model'

function mulberry32 (seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

interface RollResult { item: string; count: number }

function rollBarter121 (rng: () => number): RollResult {
  let pick = rng() * BARTER_WEIGHT
  for (const entry of BARTER_TABLE) {
    pick -= entry.weight
    if (pick < 0) {
      const span = entry.max - entry.min + 1
      const count = entry.min + Math.floor(rng() * span)
      return { item: entry.item, count }
    }
  }
  const last = BARTER_TABLE[BARTER_TABLE.length - 1]!
  return { item: last.item, count: last.min }
}

interface EpisodeStats {
  reached: boolean
  seconds: number
  ingotsSpent: number
  movedToSecondBastion: boolean
  usedEndermen: boolean
  pearls: number
  obsidian: number
  fireRes: number
  string: number
}

function simulateEpisode (
  rng: () => number,
  opts: {
    required: number
    site1Gold: number
    site2Gold?: number
    site2Travel?: number
    delivery: number
    endermenSecondsPerPearl?: number
    wants?: BarterState['wants']
  }
): EpisodeStats {
  let pearls = 0
  let obsidian = 0
  let fireRes = 0
  let stringCount = 0
  let carriedGold = 0
  let here: { gold: number; travelSeconds: number } | null = { gold: opts.site1Gold, travelSeconds: 0 }
  let next: Array<{ gold: number; travelSeconds: number }> = opts.site2Gold
    ? [{ gold: opts.site2Gold, travelSeconds: opts.site2Travel ?? 150 }]
    : []
  let seconds = 0
  let ingotsSpent = 0
  let movedToSecondBastion = false
  let usedEndermen = false
  const t = DEFAULT_TIMING

  for (let step = 0; step < 80; step++) {
    const wants = opts.wants
      ? {
          ...(opts.wants.fire_resistance ? { fire_resistance: { ...opts.wants.fire_resistance, have: fireRes } } : {}),
          ...(opts.wants.obsidian ? { obsidian: { ...opts.wants.obsidian, have: obsidian } } : {}),
          ...(opts.wants.string ? { string: { ...opts.wants.string, have: stringCount } } : {})
        }
      : undefined
    const state: BarterState = {
      pearls,
      required: opts.required,
      gold: carriedGold,
      here,
      next,
      delivery: opts.delivery,
      timing: t,
      endermenSecondsPerPearl: opts.endermenSecondsPerPearl,
      wants
    }
    const decision = barterPlan(state)
    if (decision.action === 'stop') break
    if (decision.action === 'mine') {
      const batch = Math.min(decision.batch, here?.gold ?? 0)
      if (batch <= 0) break
      here!.gold -= batch
      carriedGold += batch
      seconds += batch * t.mineSecondsPerIngot + t.switchSeconds
      continue
    }
    if (decision.action === 'trade') {
      const limit = Math.min(carriedGold, Math.max(1, decision.batch))
      for (let i = 0; i < limit && carriedGold > 0; i++) {
        carriedGold--
        ingotsSpent++
        seconds += t.tradeSecondsPerIngot
        const roll = rollBarter121(rng)
        if (rng() <= opts.delivery) {
          if (roll.item === 'ender_pearl') pearls += roll.count
          else if (roll.item === 'obsidian') obsidian += roll.count
          else if (/^fire_resistance_/.test(roll.item)) fireRes += roll.count
          else if (roll.item === 'string') stringCount += roll.count
        }
        if (pearls >= opts.required && !wants) break
      }
      continue
    }
    if (decision.action === 'move') {
      const idx = decision.site ?? 0
      const target = next[idx]
      if (!target) break
      seconds += target.travelSeconds
      here = { gold: target.gold, travelSeconds: 0 }
      next = next.filter((_, i) => i !== idx)
      movedToSecondBastion = true
      continue
    }
    if (decision.action === 'endermen') {
      const need = Math.max(0, opts.required - pearls)
      if (need <= 0 || opts.endermenSecondsPerPearl == null) break
      seconds += need * opts.endermenSecondsPerPearl
      pearls += need
      usedEndermen = true
      break
    }
  }

  return {
    reached: pearls >= opts.required,
    seconds,
    ingotsSpent,
    movedToSecondBastion,
    usedEndermen,
    pearls,
    obsidian,
    fireRes,
    string: stringCount
  }
}

test('Java 1.21.11 barter loot table has exact 469 total weight and key speedrun entries', () => {
  assert.equal(BARTER_WEIGHT, 469)
  const byName = new Map(BARTER_TABLE.map(e => [e.item, e]))
  assert.deepEqual(byName.get('ender_pearl'), { item: 'ender_pearl', weight: 10, min: 2, max: 4 })
  assert.deepEqual(byName.get('dried_ghast'), { item: 'dried_ghast', weight: 10, min: 1, max: 1 })
  assert.deepEqual(byName.get('fire_resistance_potion'), { item: 'fire_resistance_potion', weight: 8, min: 1, max: 1 })
  assert.deepEqual(byName.get('fire_resistance_splash_potion'), { item: 'fire_resistance_splash_potion', weight: 8, min: 1, max: 1 })
  assert.deepEqual(byName.get('obsidian'), { item: 'obsidian', weight: 40, min: 1, max: 1 })
  assert.deepEqual(byName.get('string'), { item: 'string', weight: 20, min: 3, max: 9 })
  assert.deepEqual(byName.get('fire_charge'), { item: 'fire_charge', weight: 40, min: 1, max: 1 })
  assert.ok(Math.abs(meanPerIngot('ender_pearl', 1) - (10 / 469) * 3) < 1e-12)
  assert.ok(Math.abs(meanPerIngot('fire_resistance', 1) - 16 / 469) < 1e-12)
  assert.ok(Math.abs(meanPerIngot('obsidian', 1) - 40 / 469) < 1e-12)
  assert.ok(Math.abs(deliveryEstimate(0, 0) - 0.85) < 1e-12)
})

test('1000-trial Monte-Carlo barter matches analytical chanceAll, expectedIngots and secondary loot rates (q=0.85 & q=1.0)', () => {
  const TRIALS = 1000
  for (const q of [1.0, 0.85]) {
    const rng = mulberry32(q === 1 ? 12111 : 12185)
    let hit12At144 = 0
    let totalIngotsTo12 = 0
    let totalObsAt144 = 0
    let totalFrAt144 = 0
    let totalStringAt144 = 0
    for (let t = 0; t < TRIALS; t++) {
      let pearls = 0
      let obs144 = 0
      let fr144 = 0
      let str144 = 0
      for (let ingots = 1; ingots <= 144; ingots++) {
        const roll = rollBarter121(rng)
        if (rng() <= q) {
          if (roll.item === 'ender_pearl') pearls += roll.count
          else if (roll.item === 'obsidian') obs144 += roll.count
          else if (/^fire_resistance_/.test(roll.item)) fr144 += roll.count
          else if (roll.item === 'string') str144 += roll.count
        }
      }
      if (pearls >= 12) hit12At144++
      // Independent stopping-time draw for expectedIngots(12 pearls):
      let p2 = 0
      let n2 = 0
      while (p2 < 12 && n2 < 3000) {
        n2++
        const roll = rollBarter121(rng)
        if (roll.item === 'ender_pearl' && rng() <= q) p2 += roll.count
      }
      totalIngotsTo12 += n2
      totalObsAt144 += obs144
      totalFrAt144 += fr144
      totalStringAt144 += str144
    }

    const empP12 = hit12At144 / TRIALS
    const exactP12 = chanceAll(144, { ender_pearl: 12 }, q)
    const seP = Math.sqrt(exactP12 * (1 - exactP12) / TRIALS)
    assert.ok(Math.abs(empP12 - exactP12) <= 3.5 * seP, `q=${q}: empP12=${empP12.toFixed(3)} vs exact=${exactP12.toFixed(3)}`)

    const empMeanIngots = totalIngotsTo12 / TRIALS
    const exactMeanIngots = expectedIngots({ ender_pearl: 12 }, q)
    assert.ok(Math.abs(empMeanIngots - exactMeanIngots) / exactMeanIngots < 0.08, `q=${q}: empMean=${empMeanIngots.toFixed(1)} vs exact=${exactMeanIngots.toFixed(1)}`)

    const empObs = totalObsAt144 / TRIALS
    const exactObs = 144 * meanPerIngot('obsidian', q)
    assert.ok(Math.abs(empObs - exactObs) < 1.0, `q=${q}: empObs=${empObs.toFixed(2)} vs exact=${exactObs.toFixed(2)}`)

    const empFr = totalFrAt144 / TRIALS
    const exactFr = 144 * meanPerIngot('fire_resistance', q)
    assert.ok(Math.abs(empFr - exactFr) < 0.6, `q=${q}: empFr=${empFr.toFixed(2)} vs exact=${exactFr.toFixed(2)}`)

    const empStr = totalStringAt144 / TRIALS
    const exactStr = 144 * meanPerIngot('string', q)
    assert.ok(Math.abs(empStr - exactStr) < 2.5, `q=${q}: empStr=${empStr.toFixed(2)} vs exact=${exactStr.toFixed(2)}`)
  }
})

test('1000-trial switching policy: 1st bastion -> 2nd bastion vs Endermen fallback by price', () => {
  // Case A: 1st bastion has 108 ingots (12 gold blocks), 2nd bastion 120s away with 144 ingots,
  // expensive Endermen without a known warped forest (160s/pearl -> >124s/pearl effective 2nd-bastion rate).
  const rngA = mulberry32(46901)
  let reachedA = 0
  let movedA = 0
  let endermenA = 0
  let sumSecA = 0
  for (let i = 0; i < 1000; i++) {
    const ep = simulateEpisode(rngA, {
      required: 12,
      site1Gold: 108,
      site2Gold: 144,
      site2Travel: 120,
      delivery: 0.85,
      endermenSecondsPerPearl: 160
    })
    if (ep.reached) reachedA++
    if (ep.movedToSecondBastion) movedA++
    if (ep.usedEndermen) endermenA++
    sumSecA += ep.seconds
  }
  assert.equal(reachedA, 1000, 'all 1000 trials reach 12 pearls with 2nd bastion + Endermen fallback')
  // With 108 ingots at q=0.85, P(>=12 pearls) ~ 0.10, so most runs need a follow-up; slow Endermen (160s/pearl) favors moving when deficit is large.
  assert.ok(movedA > 400, `expected frequent 2nd-bastion transitions when Endermen cost 160s/pearl, got ${movedA}`)
  assert.ok(endermenA > 100, `expected Endermen top-up for small deficits/exhausted 2nd bastion, got ${endermenA}`)
  assert.ok(sumSecA / 1000 < 2000, `mean time should stay bounded, got ${(sumSecA / 1000).toFixed(1)}s`)

  // Case B: Fast warped-forest Endermen (40s/pearl) vs far 2nd bastion (280s travel) -> prefers Endermen when 1st bastion runs dry.
  const rngB = mulberry32(46902)
  let reachedB = 0
  let movedB = 0
  let endermenB = 0
  for (let i = 0; i < 1000; i++) {
    const ep = simulateEpisode(rngB, {
      required: 12,
      site1Gold: 108,
      site2Gold: 144,
      site2Travel: 280,
      delivery: 0.85,
      endermenSecondsPerPearl: 40
    })
    if (ep.reached) reachedB++
    if (ep.movedToSecondBastion) movedB++
    if (ep.usedEndermen) endermenB++
  }
  assert.equal(reachedB, 1000)
  assert.equal(movedB, 0, 'fast warped-forest Endermen (40s/pearl) should beat a 280s trek to a 2nd bastion')
  assert.ok(endermenB > 700, `expected >700 Endermen top-ups when 1st bastion has 108 ingots, got ${endermenB}`)
})

test('ingotsFor 50% and 80% confidence quantiles match 1.21.11 speedrun reality (~180-340 ingots)', () => {
  const n50 = ingotsFor({ ender_pearl: 12 }, 0.5, 0.85)
  const n80 = ingotsFor({ ender_pearl: 12 }, 0.8, 0.85)
  assert.ok(n50 >= 180 && n50 <= 250, `50% quantile at q=0.85 expected in 180..250, got ${n50}`)
  assert.ok(n80 >= 260 && n80 <= 360, `80% quantile at q=0.85 expected in 260..360, got ${n80}`)
})

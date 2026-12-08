'use strict'
// Offline simulator for Java 1.21.11 Ender Dragon Bed-Cycle, Crystal Healing,
// and Melee Perch Finish (Level 1 — runs in milliseconds).
//
// Mechanics cross-checked against Java 1.21.11 & daemon/src/dragon/:
//   - Bed explosion: power R = 5.0 (diameter 2R = 10.0), impact i = max(0, 1 - dist/10) * exposure,
//     damage = round((i*i + i) / 2 * 70 + 1) (ServerExplosion / evade-raw.ts bedDamage).
//   - EnderDragon sitting takeoff cap: sittingDamageReceived >= 0.25 * 200 = 50.0 triggers
//     immediate transition to TAKEOFF (EnderDragon.hurt). Damage during LANDING phase (1 tick
//     before sitting) does NOT increment sittingDamageReceived (true one-cycle opener).
//   - EndCrystal healing: +1 HP every 10 ticks (+2.0 HP/s) while tethered within 32 blocks.
//   - Melee on EnderDragonPart: NO crits (not LivingEntity); head = full weapon damage
//     (iron_sword=6, diamond_sword=7, iron_axe=9); neck/body = dmg/4 + 1; sword cooldown 625 ms,
//     axe cooldown 1111 ms, hurt immunity 500 ms (10 ticks).
import test from 'node:test'
import assert from 'node:assert/strict'

const DRAGON_MAX_HP = 200
const SITTING_TAKEOFF_DMG = 50
const BED_RADIUS = 5.0
const BED_DIAMETER = BED_RADIUS * 2.0
const CRYSTAL_HEAL_PER_SEC = 2.0

interface Vec3Like { x: number; y: number; z: number }

function dist3 (a: Vec3Like, b: Vec3Like): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
}

/** Java 1.21.11 ServerExplosion damage for bed power=5.0 (matches evade-raw.ts bedDamage). */
function bedDamage121 (dist: number, exposure = 1.0): number {
  if (dist >= BED_DIAMETER || exposure <= 0) return 0
  const i = Math.max(0, 1 - dist / BED_DIAMETER) * Math.min(1, exposure)
  return Math.round(((i * i + i) / 2) * 70 + 1)
}

/** Player armor reduction in Java 1.21.11 (normal difficulty, no Protection enchants). */
function applyArmor121 (rawDmg: number, armor: number, toughness = 0): number {
  if (rawDmg <= 0) return 0
  const eff = Math.max(armor / 5, armor - (4 * rawDmg) / (toughness + 8))
  const reduced = rawDmg * (1 - Math.min(20, eff) / 25)
  return Math.round(reduced * 100) / 100
}

/**
 * Geometry model for perched EnderDragon head vs bed head at lift = 0 / 1 / 2.
 * Dragon perches at fountain center (0.5, P, 0.5); head protrudes ~3.5 blocks horizontally
 * at y = P + 1.8. Bed head is placed adjacent to head horizontally (horizontal offset ~0.5..1.2)
 * at y = P + lift, explosion center at y + 0.5.
 * Portal bedrock rim partially occludes explosion rays at lift = 0 (exposure ~0.78),
 * opens significantly at lift = 1 (~0.92), and is nearly unobstructed at lift = 2 (~0.97).
 */
interface LiftProfile {
  lift: 0 | 1 | 2
  bedCenter: Vec3Like
  dragonHead: Vec3Like
  dragonExposure: number
  botShieldedExposure: number
  botUnshieldedExposure: number
  botDist: number
}

function liftProfile (lift: 0 | 1 | 2, horizOffset = 0.8): LiftProfile {
  const podiumY = 64
  const dragonHead: Vec3Like = { x: 0.5, y: podiumY + 1.8, z: 4.0 }
  const bedCenter: Vec3Like = { x: 0.5, y: podiumY + lift + 0.5, z: 4.0 + horizOffset }
  // Bot stands behind solid 1-block shield wall at B = H - 3*D (distance ~3.2 blocks)
  const botDist = 3.2
  const dragonExposure = lift === 0 ? 0.78 : lift === 1 ? 0.92 : 0.97
  const botShieldedExposure = 0.125
  const botUnshieldedExposure = 1.0
  return { lift, bedCenter, dragonHead, dragonExposure, botShieldedExposure, botUnshieldedExposure, botDist }
}

interface WeaponSpec {
  name: string
  damage: number
  cooldownMs: number
}

const WEAPONS: Record<string, WeaponSpec> = {
  iron_sword: { name: 'iron_sword', damage: 6, cooldownMs: 625 },
  diamond_sword: { name: 'diamond_sword', damage: 7, cooldownMs: 625 },
  iron_axe: { name: 'iron_axe', damage: 9, cooldownMs: 1111 }
}

function meleeHitDamage (weapon: WeaponSpec, part: 'head' | 'neck' | 'body'): number {
  return part === 'head' ? weapon.damage : weapon.damage / 4 + 1
}

interface FightPolicy {
  name: string
  beds: number
  crystalsStart: number
  clearCrystalsFirst: boolean
  /** Click 1st bed 1 tick before sitting (LANDING phase: bypasses sittingDamageReceived). */
  oneCycleOpener: boolean
  /** Max beds bot can detonate within one sitting window before dragon finishes takeoff. */
  maxBedsPerSittingWindow: number
  lift: 0 | 1 | 2
  weapon: WeaponSpec
  /** Fraction of melee swings that land on head (vs body) when within 3.0b reach. */
  meleeHeadRate: number
  /** Max melee swings landed per perch when out of beds (models reach uptime). */
  maxMeleeSwingsPerPerch: number
  /** Mean flight interval between perches in seconds. */
  flightSecsBetweenPerches: number
  /** Time to destroy all 10 crystals (including 2 caged) in seconds. */
  crystalClearSecs: number
  /** Max total fight budget in seconds. */
  budgetSecs: number
}

interface FightResult {
  policy: string
  killed: boolean
  dragonHp: number
  perches: number
  bedsUsed: number
  meleeSwings: number
  crystalsLeft: number
  elapsedSecs: number
  hpTrace: number[]
}

function simulateDragonFight (p: FightPolicy): FightResult {
  let hp = DRAGON_MAX_HP
  let bedsLeft = p.beds
  let crystalsLeft = p.crystalsStart
  let elapsed = 0
  let perches = 0
  let meleeSwings = 0
  const hpTrace: number[] = [hp]

  const prof = liftProfile(p.lift)
  const dmgPerBed = bedDamage121(dist3(prof.bedCenter, prof.dragonHead), prof.dragonExposure)

  // Phase 1: optional crystal clearing before committing beds
  if (p.clearCrystalsFirst && crystalsLeft > 0) {
    elapsed += p.crystalClearSecs
    crystalsLeft = 0
  }

  while (hp > 0 && elapsed < p.budgetSecs) {
    // Flight time before next perch
    elapsed += p.flightSecsBetweenPerches
    if (elapsed > p.budgetSecs) break

    // Crystal healing during flight (tethered ~55% of flight time when crystals remain)
    if (crystalsLeft > 0 && hp < DRAGON_MAX_HP) {
      const tetherDuty = Math.min(0.85, 0.25 + 0.06 * crystalsLeft)
      const healed = Math.round(p.flightSecsBetweenPerches * tetherDuty * CRYSTAL_HEAL_PER_SEC)
      hp = Math.min(DRAGON_MAX_HP, hp + healed)
    }

    perches++
    let sitDmg = 0

    if (bedsLeft > 0) {
      // Optional true one-cycle opener: LANDING tick bed does NOT count toward sitting takeoff cap
      if (p.oneCycleOpener && bedsLeft > 0 && hp > 0) {
        bedsLeft--
        hp = Math.max(0, hp - dmgPerBed)
        elapsed += 0.6
      }

      // Sitting window beds: dragon triggers TAKEOFF once sitDmg >= 50, but rapid placement
      // can land up to maxBedsPerSittingWindow beds before the dragon lifts out of range.
      let usedThisSit = 0
      while (bedsLeft > 0 && hp > 0 && usedThisSit < p.maxBedsPerSittingWindow) {
        if (sitDmg >= SITTING_TAKEOFF_DMG && !p.oneCycleOpener) break
        bedsLeft--
        usedThisSit++
        hp = Math.max(0, hp - dmgPerBed)
        sitDmg += dmgPerBed
        elapsed += 1.4
        // In standard sitting (non-one-cycle), crossing 50 HP ends the perch after this bed
        if (!p.oneCycleOpener && sitDmg >= SITTING_TAKEOFF_DMG) break
      }
      // If dragon is still sitting (<50 sitDmg cap) after beds in this perch, top up with sword hits
      if (hp > 0 && sitDmg < SITTING_TAKEOFF_DMG) {
        const stepSecs = Math.max(0.5, p.weapon.cooldownMs / 1000)
        for (let s = 0; s < p.maxMeleeSwingsPerPerch && hp > 0 && sitDmg < SITTING_TAKEOFF_DMG; s++) {
          const isHead = (s / Math.max(1, p.maxMeleeSwingsPerPerch)) < p.meleeHeadRate
          const d = meleeHitDamage(p.weapon, isHead ? 'head' : 'body')
          hp = Math.max(0, hp - d)
          sitDmg += d
          meleeSwings++
          elapsed += stepSecs
        }
      }
    } else {
      // Pure melee perch
      const stepSecs = Math.max(0.5, p.weapon.cooldownMs / 1000)
      for (let s = 0; s < p.maxMeleeSwingsPerPerch && hp > 0 && sitDmg < SITTING_TAKEOFF_DMG; s++) {
        const isHead = (s / Math.max(1, p.maxMeleeSwingsPerPerch)) < p.meleeHeadRate
        const d = meleeHitDamage(p.weapon, isHead ? 'head' : 'body')
        hp = Math.max(0, hp - d)
        sitDmg += d
        meleeSwings++
        elapsed += stepSecs
      }
    }

    hpTrace.push(Math.round(hp))
    elapsed += 8 // perch departure / reposition overhead
  }

  return {
    policy: p.name,
    killed: hp <= 0,
    dragonHp: Math.round(hp),
    perches,
    bedsUsed: p.beds - bedsLeft,
    meleeSwings,
    crystalsLeft,
    elapsedSecs: Math.round(elapsed),
    hpTrace
  }
}

test('1.21.11 bed explosion damage vs lift=0/1/2 and shield-wall self-damage safety', () => {
  const l0 = liftProfile(0)
  const l1 = liftProfile(1)
  const l2 = liftProfile(2)

  const d0 = bedDamage121(dist3(l0.bedCenter, l0.dragonHead), l0.dragonExposure)
  const d1 = bedDamage121(dist3(l1.bedCenter, l1.dragonHead), l1.dragonExposure)
  const d2 = bedDamage121(dist3(l2.bedCenter, l2.dragonHead), l2.dragonExposure)

  // Higher lift reduces vertical offset to dragon head (y = P+1.8) and clears portal rim occlusion
  assert.ok(d0 >= 38 && d0 <= 48, `lift=0 expected ~42 dmg, got ${d0}`)
  assert.ok(d1 >= 52 && d1 <= 64, `lift=1 expected ~55-62 dmg (matches w17c s4 62.0), got ${d1}`)
  assert.ok(d2 >= 56 && d2 <= 68, `lift=2 expected ~60-66 dmg, got ${d2}`)
  assert.ok(d0 < d1 && d1 < d2, `damage must strictly increase with lift: ${d0} < ${d1} < ${d2}`)

  // 4 beds at lift=1 or lift=2 exceed 200 HP; lift=0 (39 dmg) needs 6 beds (or 5 beds + 1 sword hit)
  assert.ok(d0 * 5 < DRAGON_MAX_HP && d0 * 6 >= DRAGON_MAX_HP, `lift=0 needs 6 beds pure (5*${d0}=${d0 * 5})`)
  assert.ok(d1 * 4 >= DRAGON_MAX_HP, `lift=1 kills in 4 beds (4*${d1}=${d1 * 4})`)
  assert.ok(d2 * 4 >= DRAGON_MAX_HP, `lift=2 kills in 4 beds (4*${d2}=${d2 * 4})`)

  // Shield wall safety check for player (iron armor = 15 armor pts vs unarmored = 0)
  const selfRawShielded = bedDamage121(l1.botDist, l1.botShieldedExposure)
  const selfIronShielded = applyArmor121(selfRawShielded, 15, 0)
  const selfUnshieldedRaw = bedDamage121(l1.botDist, l1.botUnshieldedExposure)
  assert.ok(selfRawShielded <= 6, `shielded unarmored self-damage must stay low (<=6 HP), got ${selfRawShielded}`)
  assert.ok(selfIronShielded <= 4, `shielded iron-armor self-damage must be minimal (<=4 HP), got ${selfIronShielded}`)
  assert.ok(selfUnshieldedRaw >= 35, `unshielded bed at 3.2b must be lethal (>=35 HP), got ${selfUnshieldedRaw}`)
})

test('reproduces w17c early-bed waste with live crystals vs clear-first and true one-cycle', () => {
  // Policy A: W17C bug — burns beds 1 per perch while crystals are alive, then poor melee reach
  const w17cBug = simulateDragonFight({
    name: 'w17c-early-beds-with-crystals',
    beds: 6,
    crystalsStart: 10,
    clearCrystalsFirst: false,
    oneCycleOpener: false,
    maxBedsPerSittingWindow: 1,
    lift: 0,
    weapon: WEAPONS.iron_sword!,
    meleeHeadRate: 0.1,
    maxMeleeSwingsPerPerch: 1,
    flightSecsBetweenPerches: 55,
    crystalClearSecs: 0,
    budgetSecs: 1800
  })
  assert.equal(w17cBug.killed, false, 'burning 1 bed/perch against 10 live crystals fails to kill')
  assert.equal(w17cBug.bedsUsed, 6, 'all 6 beds wasted against crystal healing')
  assert.ok(w17cBug.dragonHp >= 100, `dragon heals back up, remaining HP=${w17cBug.dragonHp}`)

  // Policy B: Clear crystals first, then 4 beds at lift=1 (1 bed per perch hits >=50 takeoff cap)
  const clearThenBeds = simulateDragonFight({
    name: 'clear-crystals-then-lift1-beds',
    beds: 6,
    crystalsStart: 10,
    clearCrystalsFirst: true,
    oneCycleOpener: false,
    maxBedsPerSittingWindow: 2,
    lift: 1,
    weapon: WEAPONS.iron_sword!,
    meleeHeadRate: 1.0,
    maxMeleeSwingsPerPerch: 10,
    flightSecsBetweenPerches: 55,
    crystalClearSecs: 300,
    budgetSecs: 1800
  })
  assert.equal(clearThenBeds.killed, true, `clear+lift1 must kill dragon, got ${JSON.stringify(clearThenBeds)}`)
  assert.ok(clearThenBeds.bedsUsed <= 4, `should kill in <=4 beds at lift=1, used ${clearThenBeds.bedsUsed}`)
  assert.ok(clearThenBeds.perches <= 4, `should finish in <=4 perches, took ${clearThenBeds.perches}`)
  assert.ok(clearThenBeds.elapsedSecs <= 600, `total kill time <=10m, took ${clearThenBeds.elapsedSecs}s`)

  // Policy C: True one-cycle (LANDING opener + 3 rapid sitting beds at lift=1) kills in 1 perch even with 10 crystals!
  const oneCycle = simulateDragonFight({
    name: 'true-one-cycle-lift1',
    beds: 5,
    crystalsStart: 10,
    clearCrystalsFirst: false,
    oneCycleOpener: true,
    maxBedsPerSittingWindow: 4,
    lift: 1,
    weapon: WEAPONS.iron_sword!,
    meleeHeadRate: 1.0,
    maxMeleeSwingsPerPerch: 10,
    flightSecsBetweenPerches: 45,
    crystalClearSecs: 0,
    budgetSecs: 1800
  })
  assert.equal(oneCycle.killed, true, `one-cycle must kill dragon, got ${JSON.stringify(oneCycle)}`)
  assert.equal(oneCycle.perches, 1, `one-cycle must kill in 1 perch, took ${oneCycle.perches}`)
  assert.ok(oneCycle.bedsUsed <= 4, `one-cycle at lift=1 uses <=4 beds, used ${oneCycle.bedsUsed}`)
  assert.ok(oneCycle.elapsedSecs <= 90, `one-cycle finishes in <=90s, took ${oneCycle.elapsedSecs}s`)
})

test('0-bed melee finish at 0/10 crystals: head-reach kills in 4 perches vs broken body-only timeout', () => {
  // Healthy head-reach melee with iron sword (6 dmg/hit, 9 hits = 54 >= 50 takeoff cap per perch)
  const healthyMelee = simulateDragonFight({
    name: 'melee-head-iron-sword',
    beds: 0,
    crystalsStart: 10,
    clearCrystalsFirst: true,
    oneCycleOpener: false,
    maxBedsPerSittingWindow: 0,
    lift: 0,
    weapon: WEAPONS.iron_sword!,
    meleeHeadRate: 1.0,
    maxMeleeSwingsPerPerch: 10,
    flightSecsBetweenPerches: 55,
    crystalClearSecs: 300,
    budgetSecs: 1800
  })
  assert.equal(healthyMelee.killed, true, '0-bed iron_sword head melee must kill dragon at 0 crystals')
  assert.equal(healthyMelee.perches, 4, `200 HP / 54 dmg per perch = 4 perches, got ${healthyMelee.perches}`)
  assert.ok(healthyMelee.meleeSwings <= 36, `expected <=36 head swings, got ${healthyMelee.meleeSwings}`)
  assert.ok(healthyMelee.elapsedSecs <= 600, `expected <=600s total, got ${healthyMelee.elapsedSecs}s`)

  // Partial-HP finish (e.g. w17c dragonHp=130 after beds spent): iron_sword finishes in <=3 perches
  const headDmgPerPerch = Math.ceil(SITTING_TAKEOFF_DMG / WEAPONS.iron_sword!.damage) * WEAPONS.iron_sword!.damage
  assert.equal(headDmgPerPerch, 54)
  assert.equal(Math.ceil(130 / headDmgPerPerch), 3)

  // Reproducing w17c s2 symptom: 26 perch entries dealing only ~15 HP total (low reach / body hits only)
  const brokenMelee = simulateDragonFight({
    name: 'melee-broken-reach-body-only',
    beds: 0,
    crystalsStart: 10,
    clearCrystalsFirst: true,
    oneCycleOpener: false,
    maxBedsPerSittingWindow: 0,
    lift: 0,
    weapon: WEAPONS.iron_sword!,
    meleeHeadRate: 0.0,
    maxMeleeSwingsPerPerch: 1,
    flightSecsBetweenPerches: 55,
    crystalClearSecs: 300,
    budgetSecs: 1800
  })
  assert.equal(brokenMelee.killed, false, 'broken 1-body-hit/perch melee times out in 30m')
  assert.ok(brokenMelee.dragonHp >= 130, `dragon survives at high HP (${brokenMelee.dragonHp})`)
})

test('budget sweep: optimal strategy matrix (0..6 beds x lift 0/1/2) achieves 100% kill rate', () => {
  for (const beds of [0, 2, 4, 5, 6]) {
    for (const lift of [0, 1, 2] as const) {
      const canOneCycle = beds >= (lift === 0 ? 6 : 4)
      const res = simulateDragonFight({
        name: `optimal-b${beds}-l${lift}`,
        beds,
        crystalsStart: 10,
        clearCrystalsFirst: !canOneCycle,
        oneCycleOpener: canOneCycle,
        maxBedsPerSittingWindow: canOneCycle ? beds : 1,
        lift,
        weapon: WEAPONS.iron_sword!,
        meleeHeadRate: 0.85,
        maxMeleeSwingsPerPerch: 10,
        flightSecsBetweenPerches: 55,
        crystalClearSecs: 300,
        budgetSecs: 1800
      })
      assert.equal(res.killed, true, `optimal policy failed for beds=${beds}, lift=${lift}: ${JSON.stringify(res)}`)
      assert.ok(res.perches <= 4, `beds=${beds}, lift=${lift} exceeded 4 perches: ${res.perches}`)
      assert.ok(res.elapsedSecs <= 650, `beds=${beds}, lift=${lift} exceeded 650s: ${res.elapsedSecs}s`)
    }
  }
})

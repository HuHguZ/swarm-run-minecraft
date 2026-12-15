export type ThreatLevel = 0 | 1 | 2 | 3 | 4
export type ActionId = 'Fight' | 'LastStand' | 'Flee' | 'Heal' | 'Eat' | 'Shield' | 'Dodge' | 'CreateDistance' | 'BlockOff' | 'PillarUp' | 'DigDown' | 'EnterPortal' | 'UseWater' | 'Hide' | 'FreeEmbedded' | 'FlightEscape' | 'PearlEscape' | 'UseFireResistance' | 'ClimbOut' | 'WebBoatEscape' | 'BoatLavaHop' | 'Surface' | 'ClearWeb' | 'EndermanCanopy'
export type ControlOwner = 'Skill' | 'Tactical' | 'Emergency'

export interface TacticalEnemy {
  id: number
  kind: string
  distance: number
  player: boolean
  threatening: boolean
  /** expected damage of one hit after our armor (combat-safety), when known */
  hit?: number
  /** Параметры известной атаки. Скрытая фаза и здоровье врага сюда не входят. */
  attack?: { everyMs: number; range: number; chaseBps: number }
  /** Только услышан или известен по недавнему урону. Сам звук не доказывает контакт. */
  unseen?: boolean
  /** a player the arena names as an enemy (watch_dangers): not striking us yet, but walks round a raised shield */
  foe?: boolean
}

/** S4d round-4 tactics (07.10): ND_S4D=0 restores the S4c behaviour for the native A/B on one code. */
export const S4D = (): boolean => process.env.ND_S4D !== '0'

export interface TacticalState {
  dimension?: string
  polarBear?: { id: number; action: string; cost: number; seconds: number; loss: number; top: number; signature: string } | null
  at: number
  health: number
  food: number
  armor: number
  weapon: boolean
  shield: boolean
  enemies: TacticalEnemy[]
  incomingProjectiles: number
  /** Видимый замах или снаряд. Известная цена пропуска учитывается до готовности защиты. */
  owGuard?: (import('../ow-shield').GuardPoint & { preventableHp?: number }) | null
  /** Opt-in OW archers without a usable shield: HP exposed while closing to sword reach. */
  owRangedApproachHp?: number
  burning: boolean
  hotFloor?: boolean
  wither?: boolean
  poison?: boolean
  hungry?: boolean
  /** Только готовка на месте даёт реген. Время печи и еды при спокойном обзоре. */
  cookMs?: number
  lava: boolean
  lavaAhead?: boolean
  fireResistance: boolean
  explosion: boolean
  /** non-mob blast source near (tactics/blast.ts, 2 blocks past the alarm: explosion is the alarm itself) */
  blast?: 'tnt' | 'falling_block' | 'charged_creeper' | 'respawn_anchor' | 'end_crystal' | 'tnt_minecart' | null
  dangerousFall: boolean
  emergencyController: boolean
  inWater: boolean
  /** Current air bubbles (0..20, vanilla scale; 20 when not submerged). */
  oxygenLevel?: number
  /** Head is submerged with a solid ceiling 1..3 blocks directly overhead (cave roof, shipwreck deck). */
  waterCeilingBlocked?: boolean
  /** submerged with air at or below 8 of 20 bubbles (or <=10 when blocked under a solid ceiling) */
  drowning?: boolean
  /** Critical drowning (oxygen <= 4, or <= 6 under a solid ceiling): Level 4 emergency, preempts skills and cooldowns. */
  criticalAir?: boolean
  /** Flagged OW physical air rescue; unlike a failed walk, breathing cannot be deferred. */
  waterEmergency?: boolean
  /** Submerged work was hit; retain defence until safe footing/pocket or recovered air without contact. */
  waterEscape?: boolean
  /** Body intersects at least one cobweb cell (hazards.webCells). */
  inWeb?: boolean
  /** Standing inside a visible damaging area_effect_cloud (Dragon's Breath, witch lingering potion). */
  inCloud?: boolean
  /** Aggroed/hostile enderman within 12 blocks in Overworld/Nether while not under a 2-high ceiling, with an overhang or blocks available. */
  endermanExposed?: boolean
  /** adult piglins in sight: hitting a brute broadcasts its anger to them (PiglinBruteAi.wasHurtBy -> PiglinAi.maybeRetaliate) */
  piglinWitnesses?: boolean
  cover: boolean
  portal: boolean
  escapeRoute: boolean
  blocks: number
  water: boolean
  edible: boolean
  canFight: boolean
  /** Близкий звук даёт повод насторожиться, но не цель для прицела. */
  heardCloseHostile?: boolean
  contact: boolean
  shelter: 'BlockOff' | 'PillarUp' | 'DigDown' | 'Hide' | null
  niche?: boolean
  /** Nether walkers the shield duel does not answer (brute, hoglin, three and more) near, and a hole or our own refuge holds. */
  netherHide?: boolean
  /** A ghast in sight with a lethal drop behind the body: its blast throws the body off the ledge. */
  ghastEdge?: boolean
  /** Damage expected during the physically planned descent, before the shelter closes. */
  digDownCostHp?: number
  /** Damage expected before the planned box, niche or pillar is ready. */
  buildCostHp?: number
  /** До защиты по текущему геометрическому плану, в игровых миллисекундах. */
  shelterMs?: number
  protectedEncounter: boolean
  embedded?: boolean
  airborne?: boolean
  aerialCombat?: boolean
  flightEscape?: boolean
  pearlEscape?: boolean
  fireResistancePotion?: boolean
  lavaClimb?: boolean
  lavaEscapePending?: boolean
  webBoatEscape?: boolean
  boatLavaHop?: boolean
  escapeExhausted?: boolean
  failedEscapes?: ActionId[]
}

export interface Candidate {
  id: ActionId
  score: number
  reason: string
  /** До эффекта, а не до окончания RPC. Нет измеримой оценки — поля нет. */
  exposure?: { ms: number; lossHp: number; readyAt: number }
}

export const hasObservedTarget = (state: TacticalState): boolean => state.enemies.some(enemy => enemy.threatening)
// Одна граница непосредственного контакта в Minecraft и на стенде.
let doctrine: typeof import('../flee').DOCTRINE
export function inContactRange(enemy: Pick<TacticalEnemy, 'kind' | 'distance'>): boolean {
  doctrine ??= (require('../flee') as typeof import('../flee')).DOCTRINE
  return enemy.distance <= 4.5 || (doctrine[enemy.kind]?.range ?? 0) >= enemy.distance
}
export const visibleGuardTarget = (state: TacticalState): boolean =>
  state.enemies.some(enemy => enemy.threatening && !enemy.unseen && enemy.distance <= 16)
const FAST_WALKERS = /^(piglin|piglin_brute|zombified_piglin|hoglin|zoglin)$/
// A nearby sealed niche breaks piglin sight without an exposed run - before melee: a piglin within reach strikes every
// second through the build, and the shield duel answers it there (try-lab-ne-piglin 14.10: niche at 1.6 blocks, 12 -> 0 hp).
export const piglinNiche = (s: TacticalState): boolean => !!s.niche && s.shield && s.shelter === 'BlockOff' &&
  hasObservedTarget(s) && s.enemies.every(e => !e.threatening || e.kind === 'piglin' && !e.player && e.distance > 3.5) &&
  !s.lava && !s.lavaAhead && !s.lavaEscapePending && !s.burning && !s.hotFloor && !s.explosion && !s.blast &&
  !s.dangerousFall && !s.emergencyController && !s.embedded && !s.inWater && !s.drowning && !s.airborne &&
  !s.failedEscapes?.includes('BlockOff')
// A sword reaches a ghast never and a hovering blaze only when it comes down to the body (farm telemetry 06.10 19:46,
// slot 21: LastStand re-selected ~100 times in 120 s against five blazes, 0 swings, death).
export const meleeReachable = (enemy: TacticalEnemy): boolean => enemy.kind !== 'ghast' && (!/^(blaze|phantom)$/.test(enemy.kind) || enemy.distance <= 3.5)
// No flight shakes a phantom, vex or bee: between swoops a phantom circles out of range, smartFlee reported "escaped"
// after 1-2 blocks and the phantom swooped again (farm 06.10 19:49, slot 17: Flee x3 at hp 6.9 -> death). Defend as in a
// dead end.
// A ghast out-ranges any run (FOLLOW_RANGE 100, javap 06.10 round 2; doctrine range 40): a flight "escaped" at 17 blocks and
// the next fireball started it again, every 2.5 s for the whole tape (stress stand v2, 11 of 14 cycles). Keep working,
// shield the shots, box up when low.
const OUTPACING = /^(phantom|vex|bee|ghast|blaze)$/
const SHOOTERS = /^(creeper|skeleton|stray|bogged|parched|pillager|witch|drowned|evoker|breeze|guardian|elder_guardian|shulker|piglin)$/
export function outpaced(state: TacticalState): boolean {
  const near = state.enemies.filter(enemy => enemy.threatening && enemy.distance <= 16)
  return state.contact && near.length > 0 && near.every(enemy => OUTPACING.test(enemy.kind))
}
// What a run buys, 0..1 - a price, not a ban (user 06.10, AGENTS.md "flexibility"; S4c replaces the round-2 bans F19-F21,
// which closed running from players, from blazes and from unseen shots at any health). A walker slower than a sprint is
// left behind (1). A flyer that outpaces any run (phantom, vex, bee) or a shooter whose reach outlasts it (blaze 48, ghast
// 64 - javap BlazeAttackGoal/GhastShootFireballGoal) is only shaken behind a wall: .3. A player sprints as fast as we do:
// .4. Shots with no foe in sight: the run is to the nearest cover, .5. A run is worth what it buys against the foe it does
// shake: a creeper or a zombie beside a phantom is still run from at full price (the worst pursuer deciding flipped the
// price each time a circling phantom crossed the 16-block edge - stand regress-creeper-build, Flee>BlockOff>Flee).
// (The "escaped at once" loops behind those bans were smartFlee's: doctrine ranges 20/40 and no players - fixed in flee.ts.)
export function runGain(state: TacticalState): number {
  // Lava: the swim to the shore. Fire on dry ground is put out by a bucket, not by running (it burns 8 s anyway).
  if (state.lava || state.burning && !state.fireResistance && state.water) return 1
  const near = state.enemies.filter(enemy => enemy.threatening && enemy.distance <= 16)
  // S4d: a shooter firing from past the 16-block horizon (observeTactics lists it only while it shoots) out-ranges the run
  // like one inside it.
  const far = S4D() ? state.enemies.filter(enemy => enemy.threatening && !enemy.player && enemy.distance > 16) : []
  if (!near.length && !far.length) return state.contact ? 1 : .5
  // S4d: a walker this armed body would fight on arrival is no reason to run before it arrives (natives s4d-ab bridge:
  // Flee from a wither skeleton 7 blocks off while burning, 3 s under the blazes, 18.7 -> 9.6 hp, then death). Not a creeper:
  // without a shield the run from one is the answer.
  // Nor a shooter: it does not come, it shoots (the retreat from a skeleton ends at its safe distance - stress-tactics).
  // Burning with no shooter around, the run is the way out of the fire cell (stand fuzz2-713: stood in fire for the spider).
  const underFire = state.enemies.some(enemy => enemy.threatening && (OUTPACING.test(enemy.kind) || SHOOTERS.test(enemy.kind) && enemy.kind !== 'creeper'))
  const awaited = (enemy: TacticalEnemy) => S4D() && state.canFight && state.weapon && !enemy.player && !SHOOTERS.test(enemy.kind) && enemy.distance > 4.5 && (!state.burning || underFire)
  // The angry enderman teleports after a retreat (flee.DOCTRINE.fast): a run buys cover, not separation. It remains a
  // walker for shelter geometry; adding it to OUTPACING would also inherit the flyer dead-end rules.
  return Math.max(...near.map(enemy => enemy.player ? .4 : OUTPACING.test(enemy.kind) || enemy.kind === 'enderman' ? .3 : /^(skeleton|stray|bogged|parched|pillager)$/.test(enemy.kind) ? .5 : awaited(enemy) ? .2 : 1), ...far.map(enemy => OUTPACING.test(enemy.kind) || enemy.kind === 'enderman' ? .3 : .5))
}
export const deadEnd = (state: TacticalState): boolean => hasObservedTarget(state) && (!!state.escapeExhausted || outpaced(state))
/** Armed body cornered without an escape route (`!escapeRoute`) while a non-creeper/non-brute melee foe is already inside
 *  2.2 blocks: a 1.5s BlockOff box cannot seal while the mob stands in our doorway hitting every second — fight back (W9-1b). */
export const meleeCornerStand = (state: TacticalState): boolean =>
  state.contact && hasObservedTarget(state) && state.weapon && !state.canFight && !state.escapeRoute && !piglinNiche(state) &&
  !(!!state.piglinWitnesses && state.enemies.some(enemy => enemy.threatening && enemy.kind === 'piglin_brute')) &&
  !state.explosion && !state.blast && !state.lava && !state.lavaEscapePending && !state.dangerousFall &&
  !state.embedded && !state.aerialCombat && !state.drowning && !state.inWater &&
  state.enemies.some(enemy => enemy.threatening && meleeReachable(enemy) && enemy.distance <= 2.2 && !/^(creeper|piglin_brute)$/.test(enemy.kind))
export const hasMeleeTarget = (state: TacticalState): boolean => state.enemies.some(enemy => enemy.threatening && meleeReachable(enemy))
export const canRepelLavaAttacker = (state: TacticalState): boolean => state.health > 0 && state.fireResistance &&
  (state.lava || !!state.lavaEscapePending) && state.weapon && state.canFight && state.contact &&
  !state.embedded && !state.explosion && !state.dangerousFall && !state.emergencyController &&
  state.enemies.some(enemy => enemy.threatening && enemy.distance <= 3)

// A fight the safety verdict abandons after the next exchange is a trade, not a favourable fight: the bot took one brute
// hit at 20 HP and then could not outrun it (stress stand brute-in-nether, cf. Full40). Cheap fights keep their verdict.
// A trade at the body (combat-safety, S4d: the walker already hits whatever we do) is sustainable by its own measure.
export function sustainableFight(verdict: { action?: string; cheap?: boolean; trade?: boolean; hit?: number; threshold?: number }, health: number): boolean {
  return verdict.action === 'fight' && (!!verdict.cheap || !!verdict.trade || health - (verdict.hit || 0) > (verdict.threshold || 0))
}

// Cover is no rest from a creeper walking up (stress stand: Heal/Hide/a held box and Dodge in turns until the blast).
export const creeperWalksUp = (state: TacticalState): boolean =>
  state.enemies.some(enemy => enemy.threatening && enemy.kind === 'creeper' && enemy.distance <= 12)

// ND_BLZ_FR_KEEP (поток blz 21.10, вкл. по умолчанию; =0 — выкл.): горячий пол (магма) без лавы при 11+ хп и с сухим выходом — шаг
// с него (Flee), а не зелье: зелья уходили на магму по дороге, к бою у спавнера огнестойкости не оставалось (bz06-s17-1, bz12-s18-3).
// Сухого выхода нет — сойти некуда, зелье.
export const frWorth = (state: TacticalState): boolean => state.lava || !!state.lavaAhead ||
  !!state.hotFloor && !state.explosion && (process.env.ND_BLZ_FR_KEEP === '0' || state.health <= 10 || !state.escapeRoute) ||
  state.burning && state.health <= 10
export const canClimbLava = (state: TacticalState): boolean =>
  (state.lava || !!state.lavaEscapePending) && !!state.lavaClimb && (state.fireResistance || state.lava && !state.escapeRoute)
// H2: after the lava exit at food 17, running cannot extinguish the residual burn.
// A 32-tick bite restores food 20 and saturation for fast regeneration. Use the
// existing healing price: a dry run cannot extinguish this fire or restore health.
export const burnRecovery = (state: TacticalState): boolean => state.burning && !state.fireResistance &&
  state.food < 20 && !state.lava && !state.lavaAhead && !state.lavaEscapePending && !state.water && !state.dangerousFall &&
  !state.emergencyController && !state.explosion && !state.contact && !state.incomingProjectiles && !hasObservedTarget(state)
export const statusRecovery = (state: TacticalState): boolean => !!(state.wither || state.poison) &&
  state.food < 20 && !state.lava && !state.lavaAhead && !state.lavaEscapePending && !state.dangerousFall &&
  !state.emergencyController && !state.explosion && !state.contact

export function threatLevel(state: TacticalState): ThreatLevel {
  if (state.health <= 0) return 0
  if (state.waterEmergency || state.criticalAir) return 4
  if (state.embedded || state.emergencyController || state.dangerousFall || state.lavaAhead || state.lava && !state.fireResistance || state.explosion) return 4
  if (state.hotFloor || state.inCloud) return 3
  const foes = state.enemies.filter(enemy => enemy.threatening && enemy.distance <= 12)
  if (state.contact && (state.health <= 6 || foes.length >= 3 && state.health < 12)) return 3
  if ((state.burning && !state.fireResistance || state.wither || state.poison) && state.health <= 8) return 3
  if ((state.poison && state.health <= 12 || state.health <= 10) && state.enemies.some(enemy => enemy.threatening && enemy.kind === 'witch' && enemy.distance <= 12)) return 3
  if (state.drowning) return 3
  if (state.endermanExposed) return 3
  if (state.inWeb && !state.lava && state.contact && state.health <= 10) return 3
  if (state.lava || state.lavaEscapePending) return 2
  // A brute, a hoglin or three walkers coming (netherHide, 8 blocks): the hole goes down before they arrive, not under them.
  // So does a ghast in sight over a lethal drop behind the body (ghastEdge), when a box can go up: before its first fireball. With
  // no box the level stays - a run from nobody "escaped" at once and looped (c16-6-3 14.10).
  if (state.waterEscape || state.owGuard || state.polarBear || state.contact || state.netherHide || state.ghastEdge && state.shelter === 'BlockOff' || state.incomingProjectiles > 0 || state.burning && !state.fireResistance || !!(state.wither || state.poison) && state.edible && state.food < 20 || state.inWeb && !state.lava) return 2
  if (foes.length || state.heardCloseHostile || state.hungry && state.edible) return 1
  return 0
}

// The hits taken while a hole goes down are its price, from every melee walker that reaches the body before the floor
// sinks (closing at up to 4 b/s from its 1.5-block reach: spider 3.9, piglin 3.5, zombie 2.3; an enderman teleports in).
// It was priced for endermen only: a zombie at the body struck through the whole dig, and the free hole (95) outbid the
// run (85) into 14 -> 6 hp before it was deep enough (stress stand rough, 40 000 tapes: 9.4% deaths, 3/4 of them DigDown>Flee).
export function digDownCost(foes: Array<{ kind: string; distance: number; hit?: number; everyMs?: number }>, digMs: number): number {
  return foes.reduce((cost, foe) => {
    if (!foe.hit || !foe.everyMs) return cost
    const arriveMs = foe.kind === 'enderman' ? 0 : Math.max(0, foe.distance - 1.5) / 4 * 1000
    return cost + foe.hit * Math.ceil(Math.max(0, digMs - arriveMs) / foe.everyMs)
  }, 0)
}

// shortcut: OW walkers and bows only; extend the estimate after calibrating other attack phases.
export function boxBuildCost(foes: Parameters<typeof digDownCost>[0], buildMs: number): number | undefined {
  return foes.every(foe => /^(zombie|husk|zombie_villager|spider|cave_spider|skeleton|stray|bogged|parched|witch)$/.test(foe.kind))
    ? digDownCost(foes, buildMs) : undefined
}

export const KEEP_WORKING = 30
export function candidates(state: TacticalState, level = threatLevel(state)): Candidate[] {
  if (level === 0) return []
  const result: Candidate[] = []
  // A failed run is evidence against that run, not against an untried local refuge (J OW death audit).
  // Reuse the existing pressure/HP price and executors; the flag is opt-in and never changes Nether or PvP alone.
  const deathMelee = process.env.ND_OW_DEATH_MELEE === '1' && String(state.dimension || '').replace(/^minecraft:/, '') === 'overworld' &&
    !state.enemies.some(enemy => enemy.threatening && enemy.player) &&
    state.enemies.some(enemy => enemy.threatening && !enemy.player && /^(zombie|husk|zombie_villager|spider|cave_spider)$/.test(enemy.kind))
  const failedRetreat = (process.env.ND_OW_NIGHT_FLEE === '1' || deathMelee) && !!state.escapeExhausted && hasObservedTarget(state) && !outpaced(state) &&
    !state.lava && !state.lavaEscapePending && !state.hotFloor && !state.inWater && !state.drowning
  // Below level 3 an action is weighed against keeping the skill going (KEEP_WORKING): a run priced down by a pursuer that
  // keeps up (a lone blaze in sight at full health: Flee 19.5) is not worth the interrupted work (stand fuzz2/fuzz-2601:
  // Hide>Flee to cover and back every 2 s at 20 hp). At level 3 anything beats standing still.
  // A contacting enderman still needs a fallback when neither a safe strike nor a local shelter is available. Its
  // discounted run must compete with the risky hole, not disappear below the "keep working" price.
  const floor = level >= 3 || state.contact && (failedRetreat || state.enemies.some(enemy => enemy.threatening && enemy.kind === 'enderman')) ? -Infinity : KEEP_WORKING
  const add = (id: ActionId, score: number, reason: string, available: boolean) => {
    const bypassCooldown = id === 'Surface' && !!(state.waterEmergency || state.criticalAir || state.drowning) || id === 'Dodge' && state.explosion
    if (available && (bypassCooldown || !state.failedEscapes?.includes(id)) && Number.isFinite(score) && score >= floor) result.push({ id, score, reason })
  }
  const critical = level >= 3
  const contact = state.contact
  const observedTarget = hasObservedTarget(state)
  const escapeExhausted = deadEnd(state)
  const niche = piglinNiche(state)
  // S1 (s1-full46/49): LastStand against a brute at the barter pit turned the watching piglins on the bot. Never strike a
  // brute in their sight; wall it off instead, even in an exhausted corner.
  const provokes = !!state.piglinWitnesses && state.enemies.some(enemy => enemy.threatening && enemy.kind === 'piglin_brute')
  const target = state.enemies.filter(enemy => enemy.threatening && meleeReachable(enemy)).sort((a, b) => a.distance - b.distance)[0]
  const melee = !!target
  // A last stand answers the foe at the body: a reachable one 13 blocks off that never engaged is no reason to walk out
  // (stress stand: a circling phantom made the cornered body attack a distant brute).
  const atBody = state.enemies.some(enemy => enemy.threatening && meleeReachable(enemy) && enemy.distance <= 6)
  // An armed, healthy body answers a circling phantom on its swoop; a box per pass only burns blocks (stress stand: box x4
  // in 20 s, also when hunger alone made the verdict "recover").
  // (Shooters that out-range a run - blaze, ghast - are walled off at any health: a wall stops their shots.)
  const swoops = outpaced(state) && !state.enemies.some(enemy => enemy.threatening && /^(blaze|ghast)$/.test(enemy.kind))
  const sheltered = (failedRetreat || !escapeExhausted || provokes || !atBody) && !(swoops && state.weapon && state.health >= 10)
  // A wall takes ~1.5 s inside the attacker's reach (contact: a brute closes 4.5 blocks in under a second): two hits that
  // leave less than the 8 HP fight floor make building in place a trade (stress stand brute-in-nether: box at 20 HP,
  // abandoned 3 ticks before the seal at 4.8 HP, cf. Full40). Break contact first, as refuge does when the walker outruns
  // the build.
  // Fast Nether walkers close 7.5–9 blocks before a box stands (piglin 3.5–5.2 b/s, box ~2.4 s): c14-7-2 14.10 & W17 sim-fuzz
  // speedrun-piglin-pack-no-gold (2 piglins at 6.506 bl. at 5 HP killed bot during BlockOff).
  const fastRange = state.health <= 8 ? 9 : 7.5
  const pressure = state.enemies.reduce((sum, enemy) => sum + (enemy.threatening && (enemy.distance <= 4.5 || FAST_WALKERS.test(enemy.kind) && enemy.distance <= fastRange)
    ? enemy.hit ?? (FAST_WALKERS.test(enemy.kind) ? 6 : 0) : 0), 0)
  // A creeper closes 4 blocks (2.7 b/s) while a wall goes up (~1.5 s), and at 4 blocks refuge refuses the box: a build
  // started inside 8 blocks was dropped a sample later (stress stand fuzz-2564: Flee>BlockOff>Flee at hp 3). A score, not a
  // gate: a box started further out keeps the score it was chosen with (arbiter SHELTERS) as the creeper walks in.
  const creeperInBuild = state.enemies.some(enemy => enemy.threatening && enemy.kind === 'creeper' && enemy.distance <= 8)
  // Compare construction against a viable run by its remaining HP; an affordable hit is not a reason to abandon cover.
  const buildReserve = state.buildCostHp !== undefined && state.escapeRoute && !state.escapeExhausted && runGain(state) > .3
    ? state.health - Math.max(0, state.buildCostHp) : undefined
  const exposedBuild = state.escapeRoute && !state.dangerousFall && (pressure > 0 && state.health - pressure * 2 < 8 || creeperInBuild || buildReserve !== undefined && buildReserve < 8)
  const creeperNear = creeperWalksUp(state)

  // A favourable verdict without a weapon is no fight (Fight needs one): score the retreats as for an unfavourable one
  // (stress stand: fists vs a husk -> Flee every few seconds, the husk follows 35 blocks).
  // Nor against blazes no sword reaches (30-40 blocks off): armed made the box 45 against the shield's 80, and the body shielded in
  // the open under three-shot volleys until it burned (c16-7-2 14.10). A ghast keeps the shield and the swat (its fireball is
  // knocked back), unless a drop waits behind (ghastEdge).
  const armed = state.canFight && state.weapon && (melee || !state.enemies.some(enemy => enemy.threatening && enemy.kind === 'blaze' && !meleeReachable(enemy)))
  // A player reaches up a 3-block pillar and down into a 2-deep hole (eye 1.62 + reach 3): only walls delay one (farm
  // telemetry 06.10, arena slot 27: DigDown against an attacking player, death).
  const playerFoe = state.enemies.some(enemy => enemy.threatening && enemy.player)
  // A primed blast or a charged creeper (radius 6) breaks the walls it would be hidden behind (farm s4-stress-6: BlockOff
  // at a charged creeper, then death).
  // Nor does it stop a flyer: a phantom swoops onto a pillar, a blaze shoots down at it (farm s1-LK-8: PillarUp x3 under
  // blazes 15 -> 5 hp, then death; stand: PillarUp against a phantom and a husk, killed on top).
  const flyer = state.enemies.some(enemy => enemy.threatening && /^(phantom|vex|bee|blaze|ghast)$/.test(enemy.kind))
  // Walls only delay a player, and the wait inside is the whole fight lost: the box holds the body until it heals while the
  // player breaks in or walks away (arena 14.10, the user: «закапываются и стоят афк и не дерутся»; 36 boxes against people in
  // 30 min). Against a player - a fight, or a short run to heal and come back; no box, no cover rest.
  const shelterHolds = !playerFoe && !(flyer && (state.shelter === 'DigDown' || state.shelter === 'PillarUp')) && !state.blast
  // Lava without fire resistance: the swim to the shore finds its own exit (lava pools have no dry 3-block run).
  const route = state.escapeRoute || state.lava && !state.fireResistance
  add('FreeEmbedded', 180, 'solid block after teleport or suffocation', !!state.embedded)
  add('FlightEscape', 172, 'loaded safe landing with elytra and rockets', (state.lava || !!state.lavaAhead) && !!state.flightEscape)
  add('PearlEscape', 166, 'safe pearl landing and enough health', (state.lava || !!state.lavaAhead) && !!state.pearlEscape)
  add('WebBoatEscape', 160, 'cobweb, two wall supports and a boat', state.lava && !!state.webBoatEscape)
  // Горение без лавы при 11+ хп — секунды по 1 хп, а зелье — на бой у спавнера (sr-i-3 10.10: все 3 выпиты до боя, смерть в огне).
  add('UseFireResistance', 156, 'available fire resistance before climbing', frWorth(state) && !state.fireResistance && !!state.fireResistancePotion)
  add('BoatLavaHop', 154, 'existing expendable boats and a visible collision-free lava route', state.lava && !!state.boatLavaHop)
  add('ClimbOut', 140, state.fireResistance ? 'fire resistant swimming or visible wall steps' : 'emergency wall climb out of lava pit', canClimbLava(state))
  add('Surface', state.waterEmergency || state.criticalAir ? 190 : state.drowning || critical || !state.canFight ? 148 : 85,
    state.waterCeilingBlocked && (state.criticalAir || state.drowning) ? 'trapped under ceiling in water; surface or dig air pocket' : state.waterEscape ? 'hurt during underwater work; reach dry ground' : 'air running out under water', !!(state.waterEmergency || state.criticalAir || state.drowning || state.waterEscape) && !state.dangerousFall)
  add('Flee', 142, state.inCloud && !state.hotFloor ? 'leave damaging effect cloud' : 'leave damaging magma', !!(state.hotFloor || state.inCloud) && !state.dangerousFall && !state.emergencyController)
  add('ClearWeb', state.contact ? 140 : 135, 'stuck in cobweb', !!state.inWeb && !state.lava && !state.dangerousFall && !state.emergencyController)
  add('EndermanCanopy', 162, 'hostile enderman; duck under or place 2-high roof', !!state.endermanExposed && !state.lava && !state.dangerousFall && !state.emergencyController && !state.explosion && !state.inWater)
  add('UseWater', 145, 'fire', state.water && state.burning && !state.fireResistance && !state.lava)
  add('Dodge', 150, 'explosion', state.explosion)
  add('EnterPortal', 115, 'nearby escape', critical && state.portal && !state.dangerousFall)
  if (state.polarBear) {
    add(state.polarBear.action as ActionId, 130, `polar bear: ${state.polarBear.seconds.toFixed(1)}s, ${state.polarBear.loss.toFixed(1)} HP`, !state.dangerousFall && !state.emergencyController)
    return result.sort((a, b) => b.score - a.score)
  }
  // Never a stand inside a blast alarm: LastStand (155) outscored Dodge (150) at a swelling charged creeper (farm s4-stress-3).
  // Nor in water: a stand among drowned outscored Surface (148) - hp 18 to 0 in a second (cl-l 14.10); with the head above water
  // LastStand and Surface took turns, hp 9 to 0 in 0.6 s (cl-s 14.10). In water the drowned swim and strike, our hits do not crit.
  // Failed ground retreats do not prove an untried refuge impossible; three close hits price the stand against it.
  const standScore = niche ? 90 : failedRetreat ? 90 / (1 + 3 * pressure / state.health) : 155
  add('LastStand', standScore, 'observed escape attempts exhausted; defend until a new exit opens', level >= 2 && observedTarget && atBody && contact && (escapeExhausted || meleeCornerStand(state)) && !provokes && !state.explosion && !state.blast && !state.lava && !state.lavaEscapePending && !state.dangerousFall && !state.embedded && !state.aerialCombat && !state.drowning && !state.inWater)
  const repel = canRepelLavaAttacker(state)
  // Closing on the selected creeper starts its fuse; a distant creeper behind a nearer walker is not that fight's price.
  const fightScore = (process.env.ND_OW_NIGHT_CREEPER === '1' && target?.kind === 'creeper' && !target.player ? 90 / (1 + (target.hit ?? 0) / state.health) : 90) /
    (1 + (state.owRangedApproachHp ?? 0) / state.health)
  add('Fight', repel ? 157 : critical ? -100 : fightScore, repel ? 'repel a close attacker before resuming the fire resistant escape' : 'favorable fight', repel || level >= 2 && observedTarget && melee && state.canFight && state.weapon && contact && !state.blast && !state.protectedEncounter && !provokes && !state.lava && !state.lavaEscapePending && !escapeExhausted)
  // The Nether guard's answer to a brute, a hoglin or three walkers near is its hole two down (their reach stops at their feet) and
  // strikes from it: a run from a brute is two axe blows in a second (c2-5-2, c2-6-3 14.10: CreateDistance "does not get away",
  // 20 -> 0; try-lab-ne-piglin: hole 1-2 deaths of 8). Its own id (PillarUp), so the arbiter leaves a running duel for it; above a
  // last stand - the hole is the new exit.
  add('PillarUp', critical ? 160 : 158, 'hole or pillar out of the reach of Nether walkers', !!state.netherHide && level >= 2 &&
    !state.blast && !state.explosion && !state.protectedEncounter && !state.lava && !state.lavaEscapePending && !state.dangerousFall &&
    !state.embedded && !state.aerialCombat && !state.inWater)
  // A dead end is about the attackers; the swim out of lava (escapeFire) is no run from them: a ghast overhead made the pool
  // a "dead end" and the body burned with no action at all (stress stand v2 fuzz2-2182/2376/4393, level 4 unhandled); under
  // fire resistance too, when no wall step offers a climb. A failed ground retreat keeps the existing unshakeable-pursuer
  // price, so a body without a payable refuge or strike can still move toward cover.
  const runOpen = !(observedTarget && state.escapeExhausted && !failedRetreat)
  const gain = runGain(state) * (failedRetreat ? .3 : 1)
  add('Flee', (critical ? 100 : 65) * gain, 'create safe distance', level >= 2 && route && !state.dangerousFall && !state.aerialCombat && !state.lavaEscapePending && runOpen)
  // Not gated by canFight: a verdict flickering at the health threshold must not invalidate the retreat in progress.
  add('CreateDistance', (!armed || !observedTarget ? 85 : 50) * gain, 'unfavorable or unidentified attacker', level >= 2 && route && !state.dangerousFall && !state.aerialCombat && !state.lavaEscapePending && runOpen)
  // A ghast over a ledge: the box beats the shield and the swat - one missed fireball throws the body into the lava sea.
  const ghastBox = !!state.ghastEdge && state.shelter === 'BlockOff'
  // Half the existing eight-HP exchange floor is the reserve after construction.
  // A roof/niche competes with the HP paid while approaching the bow. A close fight or an expensive build can still win.
  const cheaperRangedCover = state.owRangedApproachHp !== undefined && (state.buildCostHp ?? 0) < state.owRangedApproachHp
  // W24 (w23-l3-fullrun slot-2/4, w23-l2-ow slot-4): against a distant unshielded archer (>4.5 bl.) at <=14 HP or under
  // incoming fire, prefer local BlockOff/DigDown cover (95) over charging across an open cave into arrows (Fight 90).
  // W152 (W151 r1/s2: hp 3, skeleton, no shield — died exposed while digging/running; r1/s1: archers by the
  // iron mine): without a shield the shot line is the threat — a raised shield stops arrows from the front
  // (sim-world SHIELDABLE arrow), so the body must not stand or fight exposed. One arrow (3-5) at low hp is
  // near-certain death, so cover/retreat beats an open fight even when the build is not cheap: the buildCost
  // gate (< half hp) stays for the healthy case, but at hp <= 8 cover is the only thing that breaks the line.
  const unshieldedRangedCover = !state.shield && !playerFoe && (state.health <= 14 || state.incomingProjectiles > 0) &&
    !exposedBuild && ((state.buildCostHp ?? 0) < state.health * 0.5 || state.health <= 8) &&
    state.enemies.some(enemy => enemy.threatening && !enemy.player && /^(skeleton|stray|bogged|parched)$/.test(enemy.kind) && enemy.distance > 4.5)
  // Symmetric with DigDown: even after escapeExhausted (when buildReserve is skipped), a lethal BlockOff build
  // (buildCostHp >= health, e.g. zombie at d=1 during 1.5s box build at hp=4) must pay its HP cost so LastStand wins (W10-3).
  const exhaustedBuildFactor = state.buildCostHp !== undefined && buildReserve === undefined &&
    state.escapeExhausted && !niche && !ghastBox && state.buildCostHp >= state.health ? 0 : 1
  const shelterScore = (ghastBox ? 130 : niche ? 110 : exposedBuild ? 60 : critical ? 120 : armed && !cheaperRangedCover && !unshieldedRangedCover ? 45 : 95) *
    (buildReserve === undefined ? 1 : Math.max(0, Math.min(1, buildReserve / 4))) *
    exhaustedBuildFactor *
    (state.shelter === 'DigDown' && state.digDownCostHp !== undefined ? Math.max(0, 1 - state.digDownCostHp / state.health) : 1)
  // A validated shaft supplies its own closing block as it is dug; an existing pocket needs no construction.
  if (state.shelter) add(state.shelter, shelterScore, 'available refuge', level >= 2 && shelterHolds && (state.blocks > 0 || state.shelter === 'DigDown' || state.shelter === 'Hide') && !state.dangerousFall && !state.aerialCombat && !state.lava && !state.lavaEscapePending && (sheltered || niche))
  add('Hide', 110, 'existing cover', critical && state.cover && !creeperNear && !state.dangerousFall && !state.lava && sheltered && !playerFoe)
  // A shield covers one side. Against a player it is for a shot in flight, and only with no second player of theirs near:
  // the second walks round it and strikes the back (arena 14.10, the user: «с щитом против игрока стоят, я со спины подхожу
  // и такого фармлю»; 69 shields at level 1 against people in 10 min, none at a shot in flight, a second human 6-14 blocks
  // off). Without a shot the skill's own fight or retreat goes on.
  const flankers = state.enemies.filter(enemy => enemy.player && (enemy.threatening || enemy.foe) && enemy.distance <= 12).length
  // ND_OW2_ARCHER_MELEE (ow2 27.10, выкл.): лучник в досягаемости меча — бой (90), а не щит (110): вплотную скелет бьёт и в поднятый
  // щит сбоку, а щит его не убивает (скамья try-ow2-duel: скелет у тела после убитого зомби, щит/коробка 8 → 0 хп за 12 с).
  const archerAtSword = process.env.ND_OW2_ARCHER_MELEE === '1' && !!state.owGuard && state.canFight && state.weapon &&
    state.enemies.some(enemy => enemy.id === state.owGuard!.id && !enemy.player && enemy.distance <= 3.5)
  const hasThreateningFoe = visibleGuardTarget(state)
  // W17 (sim-fuzz speedrun-piglin-pack-no-gold): when another melee mob is actively pressuring us alongside an owGuard
  // shooter, standing still with a shield (110) must NOT outbid Flee (100) / refuge and get surrounded!
  const meleePackPressing = !!state.owGuard && (pressure > 0 || critical) &&
    state.enemies.some(enemy => enemy.threatening && !enemy.player && enemy.id !== state.owGuard!.id &&
      (enemy.distance <= 4.5 || FAST_WALKERS.test(enemy.kind) && enemy.distance <= fastRange))
  const onlyWitch = hasThreateningFoe && state.enemies.every(enemy => !enemy.threatening || enemy.kind === 'witch')
  const shieldScore = archerAtSword ? 70 : meleePackPressing && !state.owGuard?.preventableHp ? 55 : state.owGuard ? 110 : 80
  add('Shield', shieldScore, state.owGuard ? 'visible draw or incoming shot' : 'incoming threat', state.shield && !state.dangerousFall && !state.aerialCombat &&
    !(onlyWitch && !state.owGuard) &&
    (state.owGuard !== undefined ? !!state.owGuard : playerFoe ? state.incomingProjectiles > 0 && flankers <= 1 : (level === 1 && hasThreateningFoe) || state.incomingProjectiles > 0))
  add('Heal', 105, 'recover behind cover', state.cover && !creeperNear && state.health < 16 && state.edible && !state.dangerousFall && !state.aerialCombat && !state.lava && !state.lavaEscapePending && !playerFoe)
  const recoverBurn = burnRecovery(state)
  const recoverStatus = statusRecovery(state)
  add('Eat', recoverBurn || recoverStatus ? 105 : 45, recoverBurn ? 'restore regeneration after burning' : recoverStatus ? 'counter wither or poison' : 'restore food',
    (recoverBurn || recoverStatus || level <= 1 && (state.food < 16 || !!state.hungry && state.food < 18)) && state.edible && !state.dangerousFall)
  return result.sort((a, b) => b.score - a.score)
}

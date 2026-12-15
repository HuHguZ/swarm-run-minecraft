// NeuroDown 2.0 — Mini-Baritone unified physical safety invariants (strict TypeScript / tsconfig.core.json).
// Pure deterministic block/transition checks operating on NavWorldView (honest loaded chunks only, zero x-ray).

import type { CellSample, NavStepKind, NavWorldView, SafetyInvariants, TransitionCheck, Vec3Like } from './types'

const PASSABLE_NAMES = new Set([
  'air', 'cave_air', 'void_air',
  'short_grass', 'tall_grass', 'fern', 'large_fern', 'dead_bush', 'seagrass', 'tall_seagrass', 'kelp', 'kelp_plant',
  'snow', 'torch', 'wall_torch', 'soul_torch', 'soul_wall_torch', 'redstone_torch', 'redstone_wall_torch',
  'vine', 'weeping_vines', 'twisting_vines', 'crimson_roots', 'warped_roots', 'nether_sprouts',
  'brown_mushroom', 'red_mushroom', 'crimson_fungus', 'warped_fungus', 'sugar_cane', 'lever', 'tripwire'
])

const FALLING_NAMES = new Set([
  'gravel', 'sand', 'red_sand', 'suspicious_sand', 'suspicious_gravel',
  'anvil', 'chipped_anvil', 'damaged_anvil', 'pointed_dripstone', 'dragon_egg'
])

const FIRE_HOT_NAMES = new Set([
  'fire', 'soul_fire', 'magma_block', 'campfire', 'soul_campfire', 'sweet_berry_bush', 'cactus', 'wither_rose'
])

const FLUID_NAMES = new Set(['water', 'flowing_water', 'lava', 'flowing_lava', 'bubble_column'])
const PORTALS = new Set(['nether_portal', 'end_portal', 'end_gateway'])
// Ручной выход из кармана в Аду не разрешает ломать постройки, руды,
// предметы игрока или рамку портала, даже без списка blocksCantBreak.
const HAND_TERRAIN = new Set([
  'netherrack', 'crimson_nylium', 'warped_nylium', 'blackstone', 'basalt', 'soul_sand', 'soul_soil'
])

export function handTerrain(name: string): boolean {
  return HAND_TERRAIN.has(name)
}

const CARDINAL_6: readonly Vec3Like[] = [
  { x: 1, y: 0, z: 0 }, { x: -1, y: 0, z: 0 },
  { x: 0, y: 0, z: 1 }, { x: 0, y: 0, z: -1 },
  { x: 0, y: 1, z: 0 }, { x: 0, y: -1, z: 0 }
]

function floorPos(p: Vec3Like): { x: number; y: number; z: number } {
  return { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }
}

export function isLava(cell: CellSample | null): boolean {
  return !!cell && (cell.name === 'lava' || cell.name === 'flowing_lava')
}

// В только что открытом проёме на клиенте ещё воздух. Проверяем также
// грани, с которых в него может затечь видимая лава. Снизу вверх потока
// нет — мост над лавой по-прежнему допустим.
export function lavaIngress(world: NavWorldView, cell: Vec3Like): boolean {
  const { x, y, z } = floorPos(cell)
  return isLava(world.blockAt(x, y, z)) || isLava(world.blockAt(x, y + 1, z)) ||
    isLava(world.blockAt(x + 1, y, z)) || isLava(world.blockAt(x - 1, y, z)) ||
    isLava(world.blockAt(x, y, z + 1)) || isLava(world.blockAt(x, y, z - 1))
}

export function lavaInPassage(world: NavWorldView, to: Vec3Like, fromY = to.y): boolean {
  for (let y = to.y; y <= Math.max(to.y, fromY) + 1; y++) {
    if (lavaIngress(world, { x: to.x, y, z: to.z })) return true
  }
  return false
}

export function isWater(cell: CellSample | null): boolean {
  return !!cell && (cell.name === 'water' || cell.name === 'flowing_water' || cell.name === 'bubble_column')
}

export function isFireOrHot(cell: CellSample | null): boolean {
  return !!cell && FIRE_HOT_NAMES.has(cell.name)
}

export function isFallingBlock(cell: CellSample | null): boolean {
  return !!cell && (FALLING_NAMES.has(cell.name) || cell.name.endsWith('_concrete_powder'))
}

export function isPassable(cell: CellSample | null): boolean {
  if (!cell || PORTALS.has(cell.name)) return false
  if (cell.boundingBox === 'empty') return !isLava(cell) && !isFireOrHot(cell)
  return PASSABLE_NAMES.has(cell.name)
}

export function isSolidSupport(cell: CellSample | null): boolean {
  if (!cell) return false
  if (FLUID_NAMES.has(cell.name) || FIRE_HOT_NAMES.has(cell.name)) return false
  if (cell.boundingBox === 'empty' || PASSABLE_NAMES.has(cell.name)) return false
  return true
}

/**
 * Checks whether any block in the 1-block shell around feet (y) and head (y+1) — or within `radius` —
 * contains lava or fire/hot hazards. Unloaded cells are NOT treated as lava, only observed blocks.
 */
export function isLavaOrFireAdjacent(
  world: NavWorldView,
  pos: Vec3Like,
  opts: { avoidLava?: boolean; avoidFire?: boolean; radius?: number } = {}
): boolean {
  const avoidLava = opts.avoidLava !== false
  const avoidFire = opts.avoidFire !== false
  const radius = Math.max(1, Math.min(2, Math.floor(opts.radius ?? 1)))
  const { x, y, z } = floorPos(pos)
  const bad = (c: CellSample | null) => (avoidLava && isLava(c)) || (avoidFire && isFireOrHot(c))

  if (bad(world.blockAt(x, y, z)) || bad(world.blockAt(x, y + 1, z)) || bad(world.blockAt(x, y - 1, z))) {
    return true
  }
  if (radius === 1) {
    for (const dy of [0, 1]) {
      for (const d of CARDINAL_6) {
        if (bad(world.blockAt(x + d.x, y + dy + d.y, z + d.z))) return true
      }
    }
    return false
  }
  for (let dx = -radius; dx <= radius; dx++) {
    for (let dz = -radius; dz <= radius; dz++) {
      for (let dy = -1; dy <= 2; dy++) {
        if (bad(world.blockAt(x + dx, y + dy, z + dz))) return true
      }
    }
  }
  return false
}

/**
 * Detects unsupported falling blocks (gravel, sand, concrete powder, anvil, dripstone) directly above
 * the standing head (`y+2`) or dig ceiling (`y+3`), which collapse onto the bot when mining a 2-high cell.
 */
export function hasFallingCeiling(world: NavWorldView, pos: Vec3Like): boolean {
  const { x, y, z } = floorPos(pos)
  return isFallingBlock(world.blockAt(x, y + 2, z)) || isFallingBlock(world.blockAt(x, y + 3, z))
}

/**
 * Measures vertical drop height (in blocks) from `pos` downward until the first solid support block.
 * Returns `Infinity` if the column opens into lava, void, or unloaded chunks within `maxScan` blocks.
 */
export function dropHeight(world: NavWorldView, pos: Vec3Like, maxScan = 16): number {
  const { x, y, z } = floorPos(pos)
  const limit = Math.max(1, Math.floor(maxScan))
  for (let d = 1; d <= limit; d++) {
    const cell = world.blockAt(x, y - d, z)
    if (!cell) return Infinity
    if (isLava(cell)) return Infinity
    if (isSolidSupport(cell)) return d - 1
    if (isWater(cell)) return d - 1
  }
  return Infinity
}

/**
 * Verifies that standing at `pos` (feet at `y`, head at `y+1`, support at `y-1`) satisfies the
 * given safety invariants: solid non-hot floor, passable 2-high body clearance, and hazard isolation.
 */
export function isSafeFloor(world: NavWorldView, pos: Vec3Like, inv: SafetyInvariants): boolean {
  const { x, y, z } = floorPos(pos)
  const below = world.blockAt(x, y - 1, z)
  const feet = world.blockAt(x, y, z)
  const head = world.blockAt(x, y + 1, z)
  if (!isSolidSupport(below)) return false
  if (!isPassable(feet) || !isPassable(head)) return false
  if (inv.avoidLava && (isLava(below) || isLava(feet) || isLava(head))) return false
  if (inv.avoidFire && (isFireOrHot(below) || isFireOrHot(feet) || isFireOrHot(head))) return false
  return true
}

/**
 * Unified physical transition guard for Mini-Baritone steps (`walk`, `stepUp`, `descend`, `pillar`,
 * `tunnel`, `bridge`, `swim`, `stairs`). Enforces `maxDrop`, `avoidLava`, `avoidFire`,
 * `checkFallingCeiling`, `pickReserve`, and `requireLOS` head/corner clearance.
 */
export function canStepTransition(
  world: NavWorldView,
  from: Vec3Like,
  to: Vec3Like,
  kind: NavStepKind,
  inv: SafetyInvariants,
  pickSwingsLeft = Infinity,
  allowHandDig = false
): TransitionCheck {
  const a = floorPos(from)
  const b = floorPos(to)
  const dx = b.x - a.x
  const dy = b.y - a.y
  const dz = b.z - a.z
  const horiz = Math.abs(dx) + Math.abs(dz)
  const hand = allowHandDig && pickSwingsLeft === 0
  const upwardView = kind === 'reveal' && dy === 1

  if (horiz > 2 || Math.abs(dx) > 1 || Math.abs(dz) > 1) {
    return { ok: false, reason: 'step_too_far', drop: 0, digCount: 0 }
  }

  // Swim transitions allow moving through water without dry solid support, still respecting lava/air clearance.
  if (kind === 'swim') {
    const feet = world.blockAt(b.x, b.y, b.z)
    const head = world.blockAt(b.x, b.y + 1, b.z)
    if (!feet || !head) return { ok: false, reason: 'unloaded', drop: 0, digCount: 0 }
    if (inv.avoidLava && (isLava(feet) || isLava(head))) return { ok: false, reason: 'lava', drop: 0, digCount: 0 }
    const okFeet = isWater(feet) || isPassable(feet)
    const okHead = isWater(head) || isPassable(head)
    if (!okFeet || !okHead) return { ok: false, reason: 'blocked', drop: 0, digCount: 0 }
    return { ok: true, drop: 0, digCount: 0 }
  }

  // Diagonal horizontal movement requires at least one open corner (and both clear when requireLOS is true) to prevent corner-clipping.
  if (Math.abs(dx) === 1 && Math.abs(dz) === 1) {
    const c1 = world.blockAt(a.x + dx, a.y, a.z)
    const c2 = world.blockAt(a.x, a.y, a.z + dz)
    const h1 = world.blockAt(a.x + dx, a.y + 1, a.z)
    const h2 = world.blockAt(a.x, a.y + 1, a.z + dz)
    const corner1Clear = isPassable(c1) && isPassable(h1)
    const corner2Clear = isPassable(c2) && isPassable(h2)
    if (inv.requireLOS ? (!corner1Clear || !corner2Clear) : (!corner1Clear && !corner2Clear)) {
      return { ok: false, reason: 'diagonal_clipped', drop: 0, digCount: 0 }
    }
  }

  // Step-up / pillar / ascending stairs require head clearance above `from` (`a.y + 2`) so the jump is not ceiling-blocked.
  if (dy > 0) {
    if (dy > 1) return { ok: false, reason: 'climb_too_high', drop: 0, digCount: 0 }
    const ceiling = world.blockAt(a.x, a.y + 2, a.z)
    if (kind !== 'tunnel' && kind !== 'stairs' && !upwardView && !isPassable(ceiling)) {
      return { ok: false, reason: 'ceiling_blocked', drop: 0, digCount: 0 }
    }
  }

  // Descending transitions must strictly obey `inv.maxDrop` and never drop into lava/void.
  const drop = dy < 0 ? -dy : 0
  if (drop > inv.maxDrop) {
    return { ok: false, reason: 'drop_exceeds_max', drop, digCount: 0 }
  }
  if (kind === 'descend') {
    // Падение начинается на уровне исходных ног. После изменения карты
    // проход над местом приземления тоже может оказаться закрыт.
    for (let y = b.y + 2; y <= a.y + 1; y++) {
      if (!isPassable(world.blockAt(b.x, y, b.z))) return { ok: false, reason: 'blocked_descent', drop, digCount: 0 }
    }
    // SAFE_FALL = 3 (edges/forecast). На спуске в два блока ещё нужна
    // дистанция для торможения или видимая стенка за местом приземления.
    if (drop > 1) {
      const beyond = { x: b.x + dx, y: b.y, z: b.z + dz }
      if (!isSolidSupport(world.blockAt(beyond.x, beyond.y, beyond.z)) && !isSafeFloor(world, beyond, inv)) {
        return { ok: false, reason: 'unsafe_runout', drop, digCount: 0 }
      }
    }
  }

  const below = world.blockAt(b.x, b.y - 1, b.z)
  const feet = world.blockAt(b.x, b.y, b.z)
  const head = world.blockAt(b.x, b.y + 1, b.z)
  if ((!below && kind !== 'reveal') || !feet || (!head && !upwardView)) {
    return { ok: false, reason: 'unloaded', drop, digCount: 0 }
  }

  if (dy > 0) {
    // Вертикаль обычного прыжка 1.21.11 (v=.42, затем (v-.08)*.98)
    // даёт 1.252 блока. С нижней плиты до верха полного куба нужно 1.5.
    const support = world.blockAt(a.x, a.y - 1, a.z)?.supportHeight ?? 1
    const landing = kind === 'pillar' ? 1 : below?.supportHeight ?? 1
    if (dy + landing - support > 1.252) return { ok: false, reason: 'climb_too_high', drop, digCount: 0 }
  }

  if (inv.avoidLava && isPassable(feet) && isPassable(head) && lavaInPassage(world, b, a.y)) {
    return { ok: false, reason: 'lava_inflow', drop, digCount: 0 }
  }

  // Bridge step places support at `b.y - 1` when crossing an air gap or flush lava trench, still rejecting lava/fire at feet/head.
  if (kind === 'bridge') {
    if (dy !== 0 && (dy !== -1 || horiz !== 1 || !isSafeFloor(world, a, inv) ||
        !isPassable(world.blockAt(b.x, a.y + 1, b.z)) || !isPassable(below) || isWater(below))) {
      return { ok: false, reason: 'unsafe_bridge_down', drop, digCount: 0 }
    }
    if (inv.avoidLava && (isLava(feet) || isLava(head))) {
      return { ok: false, reason: 'lava', drop, digCount: 0 }
    }
    if (inv.avoidFire && (isFireOrHot(feet) || isFireOrHot(head))) {
      return { ok: false, reason: 'fire', drop, digCount: 0 }
    }
    if (!isPassable(feet) || !isPassable(head)) {
      return { ok: false, reason: 'blocked', drop, digCount: 0 }
    }
    if (!isSolidSupport(below) && !isPassable(below) && !isLava(below)) {
      return { ok: false, reason: 'cannot_place_bridge', drop, digCount: 0 }
    }
    return { ok: true, drop, digCount: 0 }
  }

  // Tunnel / stairs may dig solid non-hazard blocks at `feet` and `head` (respecting pickReserve, falling ceiling, and lava/fire shell).
  if (kind === 'tunnel' || kind === 'stairs' || kind === 'reveal') {
    // Убираем соседнюю ступень только с собственной твёрдой опоры.
    // В неизвестный проём нет шага до повторного осмотра после вскрытия.
    const lower = kind === 'reveal' && dy === -1
    if ((hand || lower || upwardView) && (horiz !== 1 || !isSafeFloor(world, a, inv) ||
        (lower && (!isPassable(head) || !isPassable(world.blockAt(b.x, a.y + 1, b.z)))))) {
      return { ok: false, reason: 'unsafe_dig', drop, digCount: 0 }
    }
    const revealFloor = upwardView ? !head && isSolidSupport(below) : lower ? !below || isSolidSupport(below) : dy === 0 && !below
    if (kind === 'reveal' ? !revealFloor || horiz !== 1 || !isSolidSupport(feet) : !isSolidSupport(below)) {
      return { ok: false, reason: 'no_floor_support', drop, digCount: 0 }
    }
    const digTargets: CellSample[] = []
    if (!isPassable(feet)) digTargets.push(feet)
    if (head && !isPassable(head)) digTargets.push(head)
    if (dy > 0) {
      const top = world.blockAt(a.x, a.y + 2, a.z)
      if (!top) return { ok: false, reason: 'unloaded', drop, digCount: 0 }
      if (!isPassable(top)) {
        if (inv.checkFallingCeiling && isFallingBlock(world.blockAt(a.x, a.y + 3, a.z))) {
          return { ok: false, reason: 'falling_ceiling', drop, digCount: 0 }
        }
        digTargets.push(top)
      }
    }
    if (digTargets.some(c => c.noDig || PORTALS.has(c.name) || c.name === 'bedrock' || (c.hardness ?? 0) < 0 || isLava(c) || (inv.avoidFire && isFireOrHot(c)))) {
      return { ok: false, reason: 'hazard_in_dig_path', drop, digCount: digTargets.length }
    }
    let handDigMs = 0
    if (hand) {
      for (const cell of digTargets) {
        const ms = cell.handDigMs
        if (!handTerrain(cell.name) || !ms || !Number.isFinite(ms) || ms < 0) {
          return { ok: false, reason: 'unsafe_hand_dig', drop, digCount: digTargets.length }
        }
        handDigMs += ms
      }
    } else if (digTargets.length > 0 && pickSwingsLeft - digTargets.length < inv.pickReserve) {
      return { ok: false, reason: 'pick_reserve', drop, digCount: digTargets.length }
    }
    if (digTargets.length > 0 && inv.checkFallingCeiling && hasFallingCeiling(world, b)) {
      return { ok: false, reason: 'falling_ceiling', drop, digCount: digTargets.length }
    }
    if (digTargets.length > 0 && isWater(world.blockAt(b.x, b.y + 2, b.z))) {
      return { ok: false, reason: 'water_ceiling', drop, digCount: digTargets.length }
    }
    if (digTargets.length > 0 && (inv.avoidLava || inv.avoidFire) &&
        isLavaOrFireAdjacent(world, b, { avoidLava: inv.avoidLava, avoidFire: inv.avoidFire, radius: 1 })) {
      return { ok: false, reason: 'adjacent_hazard', drop, digCount: digTargets.length }
    }
    return handDigMs ? { ok: true, drop, digCount: digTargets.length, handDigMs }
      : { ok: true, drop, digCount: digTargets.length }
  }

  // Standard walk / stepUp / descend / pillar: destination floor must satisfy `isSafeFloor` and column drop check.
  if (kind === 'pillar') {
    if (dx !== 0 || dz !== 0 || dy !== 1) return { ok: false, reason: 'invalid_pillar', drop: 0, digCount: 0 }
    if (!isPassable(head)) return { ok: false, reason: 'ceiling_blocked', drop: 0, digCount: 0 }
    if (inv.avoidLava && isLava(feet)) return { ok: false, reason: 'lava', drop: 0, digCount: 0 }
    return { ok: true, drop: 0, digCount: 0 }
  }

  if (!isSafeFloor(world, b, inv)) {
    const actualDrop = dropHeight(world, b, inv.maxDrop + 2)
    return { ok: false, reason: actualDrop > inv.maxDrop ? 'unsafe_drop_or_floor' : 'unsafe_floor', drop: actualDrop, digCount: 0 }
  }
  return { ok: true, drop, digCount: 0 }
}

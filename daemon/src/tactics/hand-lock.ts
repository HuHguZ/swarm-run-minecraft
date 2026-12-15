// NeuroDown 2.0 Stage 2.1 — Unified priority HandLock for the active hotbar slot (strict TypeScript / tsconfig.core.json).
// Prevents lower-priority actions (BlockOff, digging, attacking, shielding) from stealing the hand mid-meal or mid-L4 emergency.

import * as clock from '../game-clock'

export const HAND_PRIORITY = {
  L4_EMERGENCY: 100, // lava climb / water bucket clutch / fire-resistance potion drink
  CONSUME: 80,       // active 1.6s meal (eat) or potion drink
  DEFENSE: 60,       // raised shield guard
  BUILD: 40,         // instant shelter box / block placement / bridging
  WORK: 20           // digging, mining, melee strikes, crafting
} as const

export type HandLockKind = 'emergency' | 'consume' | 'defense' | 'build' | 'work'

export interface HandLease {
  readonly owner: string
  readonly kind: HandLockKind
  readonly priority: number
  readonly acquiredAt: number
  readonly expiresAt: number
}

// Перехват тела отменяет текущий шаг маршрута. Рука этого шага освободится
// при передаче управления. Еда и работа других владельцев от маршрута не зависят.
export function routeHand(route: { interrupted: boolean } | undefined, lease?: HandLease | null): HandLease | null {
  return route && !route.interrupted && lease?.owner === 'nav' && (lease.kind === 'work' || lease.kind === 'build') ? lease : null
}

export class HandLock {
  private lease: HandLease | null = null

  private prune(now: number): HandLease | null {
    if (this.lease && now >= this.lease.expiresAt) {
      this.lease = null
    }
    return this.lease
  }

  /**
   * Acquires (or idempotently renews for the same owner) the active hand slot lock.
   * Preempts a different owner strictly when `priority > active.priority`.
   */
  acquire(
    owner: string,
    kind: HandLockKind,
    priority: number,
    ttlMs: number,
    now: number = clock.now()
  ): boolean {
    if (!owner || !Number.isFinite(priority) || !Number.isFinite(ttlMs) || ttlMs <= 0) return false
    const active = this.prune(now)
    if (active && active.owner !== owner && priority <= active.priority) {
      return false
    }
    this.lease = {
      owner,
      kind,
      priority,
      acquiredAt: active && active.owner === owner ? active.acquiredAt : now,
      expiresAt: now + ttlMs
    }
    return true
  }

  /** Для независимых async-операций. Два вызова eat не продлевают аренду друг друга. */
  claim(owner: string, kind: HandLockKind, priority: number, ttlMs: number, now = clock.now()): HandLease | null {
    if (this.prune(now)?.owner === owner) return null
    return this.acquire(owner, kind, priority, ttlMs, now) ? this.lease : null
  }

  /** Запоздалый finally не должен снять более новую аренду с тем же именем. */
  release(owner: string | HandLease): boolean {
    if (!this.lease || (typeof owner === 'string' ? this.lease.owner !== owner : this.lease !== owner)) return false
    this.lease = null
    return true
  }

  /** Returns true when `owner` is allowed to equip/swap the active hand item at `priority`. */
  canEquip(owner: string, priority: number, now: number = clock.now()): boolean {
    const active = this.prune(now)
    if (!active) return true
    if (active.owner === owner) return true
    return priority > active.priority
  }

  /** Returns the currently active non-expired lease, or null. */
  current(now: number = clock.now()): HandLease | null {
    return this.prune(now)
  }

  /** Unconditionally clears the lock (e.g. on death or disconnect). */
  clear(): void {
    this.lease = null
  }
}

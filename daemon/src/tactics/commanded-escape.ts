import type { TacticalState } from './state'

// Динамический выход из огня/воды уступает опасности, которую он не может
// устранить. Для него решение принимает commandedEscape по наблюдению.
export const PROTECTED_MANOEUVRE = /^(evade|juke|take_cover|douse_lava|clear_water|wind_jump|pearl_to|fly_to|lance|boost_lance|boost_shot|pearl_ambush|pearl_trap|pearl_test_up|jump_down|wing_orbit|burrow|block_behind|peek_shot|wind_leap|dodge_blast|clear_web|cut_ally_web)$/
export const COMMANDED_ESCAPE = new RegExp(`${PROTECTED_MANOEUVRE.source}|^(lava_escape|escape_fire|escape_water)$`)

export function surfacingIntent(current: { name?: string; params?: Record<string, unknown> }, state?: TacticalState | null): boolean {
  const { name, params } = current
  if (name === 'escape_water' || name === 'clear_water') return true
  if (!state) return false
  const needsAir = !!(state.criticalAir || state.waterEmergency || (state.oxygenLevel ?? 20) < 18)
  if (name === 'goto') {
    const seconds = Number(params?.timeoutSeconds)
    return seconds > 0 && seconds <= 15 && state.inWater && needsAir
  }
  return (name === 'unstuck' || name === 'surface' || name === 'tunnel' && params?.direction === 'up') &&
    (state.inWater || !!state.drowning || needsAir)
}

// Timed offensive combos yield to active tactical defense before starting (so expired
// windows return ACTION_EXPIRED without cancelling an active route), while once running
// they stay protected by COMMANDED_ESCAPE.
export const TIMED_COMBOS = /^(boost_lance|boost_shot|pearl_trap)$/

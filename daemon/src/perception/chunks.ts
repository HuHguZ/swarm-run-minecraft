'use strict'
// ---------------------------------------------------------------------------
// W143 — дальность прорисовки (AGENTS.md, правило 12.12.2026): бот видит только
// загруженные чанки — сервер присылает их в пределах view-distance (ферма выкручивает
// его выше дефолта: FARM_VIEW_DISTANCE, farm.ts по умолчанию 16 = 256 бл.). Радиус
// поиска должен следовать реальному краю прорисовки, а не жёсткому потолку: как
// живой игрок, знать свою границу отрисовки. Край прощупывается blockAt (null = чанк
// не загружен); чтение мира насквозь не происходит — только край прорисовки.
// ---------------------------------------------------------------------------

const Vec3: typeof import('vec3').Vec3 = require('vec3')
import * as gameClock from '../game-clock'
const TTL_MS = 20000   // кэш края: 20 с игрового времени или пока тело не ушло > 8 бл.
const MOVE_BLK = 8
const MAX_PROBE = 384  // 24 чанков — потолок view-distance фермы (farm.ts)

/** Край прорисовки в блоках: минимальная дистанция до незагруженного чанка по 4
 *  кардинальным направлениям (удвоение + двоичное уточнение), кэш по позиции.
 *  0 — если blockAt недоступен (безопасный фолбэк: потолки поиска не мешают). */
function loadedRadius (bot: any, max: number = MAX_PROBE): number {
  const p = bot && bot.entity && bot.entity.position
  if (!p || typeof bot.blockAt !== 'function') return 0
  const now = gameClock.now()
  const c = bot._ndLoadedRadius
  if (c && now - c.t < TTL_MS && Math.hypot(p.x - c.x, p.z - c.z) < MOVE_BLK) return c.r
  let min = max
  const y = Math.floor(p.y)
  // Probes must be Vec3: bot.blockAt → world.getBlock(pos) calls pos.floored(), so a plain
  // {x,y,z} threw "pos.floored is not a function" (same trap as fortress/legs.ts climbTo).
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as Array<[number, number]>) {
    // Удвоение: последний загруженный → первый незагруженный; потом двоичное уточнение (шаг 8 бл.).
    let lo = 0, hi = 16
    while (hi < max && bot.blockAt(new Vec3(Math.floor(p.x + dx * hi), y, Math.floor(p.z + dz * hi)))) hi *= 2
    while (hi - lo > 8) {
      const mid = (lo + hi) >> 1
      if (bot.blockAt(new Vec3(Math.floor(p.x + dx * mid), y, Math.floor(p.z + dz * mid)))) lo = mid
      else hi = mid
    }
    if (lo < min) min = lo
  }
  bot._ndLoadedRadius = { x: p.x, z: p.z, r: min, t: now }
  return min
}

export { loadedRadius, MAX_PROBE, TTL_MS }

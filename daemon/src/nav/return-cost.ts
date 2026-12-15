import { Vec3 } from 'vec3'
import { verticalCost } from './astar'
import { navFeet, type NavTrail } from './trail'
import { DEFAULT_PROFILES, type Vec3Like } from './types'
import { createMineflayerWorldView, type MineflayerBotLike } from './mineflayer-world'
import type { MineflayerDriverBot } from './mineflayer-driver'
import { handTerrain, isSolidSupport } from './safety'

export interface ReturnCost {
  readonly viaTrail: boolean
  readonly distance: number
  readonly up: number
  readonly down: number
  readonly walkUnits: number
  readonly digSeconds: number
  readonly byHand: boolean
}

// Оценка до входа, не разрешение на движение. Выбираем ту же цепочку
// приземлений, что и gotoNether. При разрыве записи оцениваем прямую,
// не объявляя её проходимой. Подъём на ступень совмещается с ходьбой.
export function returnCost(bot: MineflayerBotLike & Pick<MineflayerDriverBot, 'inventory' | 'entity'>,
  home: Vec3Like, trail?: NavTrail): ReturnCost | undefined {
  if (!bot.entity?.onGround || ![home?.x, home?.y, home?.z].every(Number.isFinite)) return
  const start = navFeet({ entity: bot.entity })
  const end = { x: Math.floor(home.x), y: Math.floor(home.y), z: Math.floor(home.z) }
  const path = trail?.plan(start, end, 1) ?? []
  const maxDrop = DEFAULT_PROFILES.nether_cliff_safe.safety.maxDrop
  let distance = 0, walkUnits = 0, up = 0, down = 0, digSeconds = 0
  let from = start
  for (const to of [...path, end]) {
    const dy = to.y - from.y
    const flat = Math.hypot(to.x - from.x, to.z - from.z)
    distance += Math.hypot(flat, dy)
    if (dy >= 0) {
      up += dy
      const stairs = Math.min(dy, Math.floor(flat))
      walkUnits += flat - stairs + stairs * verticalCost.stepUp + (dy - stairs) * verticalCost.pillar
    } else {
      down -= dy
      walkUnits += Math.max(0, flat - Math.ceil(-dy / maxDrop))
      walkUnits += Math.floor(-dy / maxDrop) * verticalCost.descend(maxDrop)
      const remainder = -dy % maxDrop
      if (remainder) walkUnits += verticalCost.descend(remainder)
    }
    from = to
  }

  // Время вскрытия только для видимой породы на входе в путь. В
  // свободном тоннеле отсутствие кирки само по себе ничего не стоит.
  const byHand = !bot.inventory?.items().some(it => it.count > 0 && it.name.endsWith('_pickaxe'))
  const dx = end.x - start.x, dz = end.z - start.z
  const next = path[0] ?? (Math.abs(dx) >= Math.abs(dz)
    ? { ...start, x: start.x + Math.sign(dx) }
    : { ...start, z: start.z + Math.sign(dz) })
  if (Math.abs(next.x - start.x) + Math.abs(next.z - start.z) === 1 && Math.abs(next.y - start.y) <= 1) {
    const world = createMineflayerWorldView(bot, byHand)
    for (const y of [next.y + 1, next.y]) {
      const block = world.blockAt(next.x, y, next.z)
      if (!block || block.noDig || !isSolidSupport(block) || !handTerrain(block.name)) continue
      const ms = byHand ? block.handDigMs :
        (require('../tools') as typeof import('../tools')).bestFor(bot, bot.blockAt(new Vec3(next.x, y, next.z))).ms
      if (ms && Number.isFinite(ms)) digSeconds += ms / 1000
    }
  }
  return { viaTrail: !!path.length, distance, up, down, walkUnits, digSeconds, byHand }
}

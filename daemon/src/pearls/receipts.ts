import * as gameClock from '../game-clock'

// Vanilla BehaviorUtils.throwItem places a returned stack 0.3 below an adult piglin's eyes.
// Only attribute a stack to an adult that visibly accepted our gold in this session.
export function watchBarterLoot (bot, acceptedAt: Map<number, number>, visible: (pg: any) => boolean) {
  const result = { payouts: 0, delivered: 0, loot: {} as Record<string, number> }
  const payouts = new Set<number>()
  const paid = new Map<number, number>()
  const itemType = bot.registry?.entitiesByName?.item?.id
  const spawn = p => {
    if (p.type !== itemType || !acceptedAt.size || payouts.has(p.entityId)) return
    for (const [id, at] of acceptedAt) {
      const pg = bot.entities[id], pos = pg?.position
      if (paid.get(id) === at || !pos || gameClock.now() - at >= 12000 || Math.hypot(pos.x - p.x, pos.z - p.z) >= 0.35 ||
          Math.abs(pos.y + 1.49 - p.y) >= 0.15 || !visible(pg)) continue
      paid.set(id, at)
      payouts.add(p.entityId)
      result.payouts++
      break
    }
  }
  const collect = (collector, collected) => {
    if (collector !== bot.entity || !collected || !payouts.delete(collected.id)) return
    result.delivered++
    const item = collected.getDroppedItem?.()
    if (item?.name) result.loot[item.name] = (result.loot[item.name] || 0) + item.count
  }
  bot._client?.on('spawn_entity', spawn)
  bot.on?.('playerCollect', collect)
  return { result, close () {
    bot._client?.removeListener('spawn_entity', spawn)
    bot.removeListener?.('playerCollect', collect)
  } }
}

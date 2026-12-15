import * as clock from '../game-clock'
import { navFeet, type Vec3Like } from '../nav'
import { xyz } from '../movement'
import { gotoNether } from './nav'

// Одна память на тело и предмет поиска. Храним только точки, из которых
// действительно осмотрелись, без координат непроверенных блоков.
const observations = new WeakMap<object, Map<string, Vec3Like[]>>()

interface ScoutOptions {
  block: string
  deadline: number
  stepDistance: number
  heading?: number[]
  maxFallHp?: number
  openView: boolean
  stopIf?: () => boolean
  zoneCost?: (p: Vec3Like) => number
  remembered: () => (Vec3Like & { name: string }) | null
  scan: () => { name: string; position: Vec3Like } | null
}

interface ScoutResult {
  found: string | null
  from: Vec3Like
  now: Vec3Like
  at?: Vec3Like
  legs: string[]
  observed?: boolean
  stuck?: boolean
  note?: string
}

export async function scoutNether (session, ctl, opts: ScoutOptions): Promise<ScoutResult> {
  const bot = session.bot
  const from = xyz(bot.entity.position)
  const legs: string[] = []
  const result = () => ({ from, now: xyz(bot.entity.position), legs })
  const records = observations.get(bot) ?? new Map<string, Vec3Like[]>()
  observations.set(bot, records)
  const views = records.get(opts.block) ?? []
  records.set(opts.block, views)
  const step = Math.max(1, Math.floor(opts.stepDistance))
  const tolerance = Math.min(6, step - 1)
  while (!ctl.aborted && clock.now() < opts.deadline) {
    const here = navFeet(bot)
    const memory = opts.remembered()
    const target = memory ?? (opts.heading
      ? { x: here.x + step * opts.heading[0], z: here.z + step * opts.heading[1] }
      : here)
    const explore = !memory && !opts.heading
    // У неизвестного направления нет конкретной цели для копки.
    // Открытая разведка не должна прожигать запас инструмента.
    const strict = session.surfaceStrict || session.gotoArena
    const noDig = strict || process.env.ND_GRAPH2_EXPLORE_NODIG === '1' || (opts.openView && !memory)
    const r = await gotoNether(session, ctl, target, opts.deadline, {
      range: memory ? 4 : explore ? step - tolerance : tolerance,
      sphere: !!memory, exploreFrom: explore ? views : undefined, maxFallHp: opts.maxFallHp,
      stopIf: opts.stopIf, zoneCost: opts.zoneCost,
      allowDig: !noDig && bot.pathfinder.movements?.canDig !== false,
      allowHandDig: !noDig && !bot.inventory.items().some(i => /_pickaxe$/.test(i.name)),
      allowPlace: !strict && !opts.openView
    })
    legs.push(`${memory?.name ?? 'обзор'} ${r.moved.toFixed(1)} бл. ${r.reason ?? r.status}`)
    if (ctl.aborted || r.status === 'aborted') break
    if (r.reason === 'observed') return { ...result(), found: null, observed: true }
    const hit = opts.scan()
    if (hit) return { ...result(), found: hit.name, at: xyz(hit.position) }
    if (r.moved > 0) {
      const old = views.findIndex(p => p.x === here.x && p.y === here.y && p.z === here.z)
      if (old >= 0) views.splice(old, 1)
      views.push(here)
      if (views.length > 32) views.shift()
    }
    if (memory) continue
    if (!r.ok || !r.moved) return { ...result(), found: null, stuck: !r.moved,
      note: r.moved ? 'видимых целей на пройденном отрезке нет' : 'нет пути к новому месту обзора' }
  }
  return { ...result(), found: null, note: ctl.aborted ? 'прервано' : 'поиск окончен' }
}

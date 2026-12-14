// ND_BRUTE_MEMORY: quiet is not evidence that an observed brute left its shelter exit.
import * as clock from './game-clock'
import * as memory from './brute-memory'

type Point = { x: number; y: number; z: number }
type ExitState = { key: string; since: number; failed: number }

// W129/2 (w129-fresh slot-2@63м): stale memory alone understated the exit cost — a ~63-minute-old brute spot
// at 14.8 blocks made 'open' cheap while ~20 live piglins (gold helmet only) held the exit and killed the bot.
// Live visible threats near the exit must be priced, not just remembered brute spots.
function liveThreatNear(bot: any, exit: Point, radius = 32) {
  let piglins = 0, brute = 0, hoglin = 0, nearest: number | null = null
  try {
    const eyes: typeof import('./perception/eyes') = require('./perception/eyes')
    if (typeof eyes.entities === 'function') {
      for (const e of (eyes.entities(bot, { radius, rememberMs: 0, hearMs: 0 }) || [])) {
        if (!e || !e.seen || !e.pos) continue
        const d = Math.hypot(e.pos.x - exit.x, e.pos.z - exit.z)
        if (/^piglin_brute$/.test(e.name)) { brute++; nearest = nearest == null ? d : Math.min(nearest, d) }
        else if (/^piglin$/.test(e.name)) { piglins++; nearest = nearest == null ? d : Math.min(nearest, d) }
        else if (/^hoglin$/.test(e.name)) { hoglin++; nearest = nearest == null ? d : Math.min(nearest, d) }
      }
    }
  } catch {}
  return { piglins, brute, hoglin, nearest }
}
// Gold armor worn (any piece) makes piglins/hoglins neutral (PiglinAi.isWearingSafeArmor, 1.21.11); a full set
// is safer against an agitated gap group, and brutes hit regardless of armor.
function goldArmorPieces(bot: any): number {
  const slots = bot.inventory && bot.inventory.slots
  if (!slots) return 0
  let n = 0
  for (const s of [5, 6, 7, 8]) { const it = slots[s]; if (it && /^golden_(helmet|chestplate|leggings|boots)$/.test(it.name)) n++ }
  return n
}

export function assessExit(bot: any, exit: Point = { ...bot.entity.position, y: bot.entity.position.y + 3 }, { exposed = false }: any = {}) {
  memory.observe(bot)
  const risk = memory.riskNear(bot, exit)
  const live = liveThreatNear(bot, exit)
  const gold = goldArmorPieces(bot)
  const hp = bot.health ?? 20, food = bot.food ?? 20
  // W129/2: a brute or a piglin gap group without (full) armor makes the open exit deadly even when memory is stale/empty.
  const dangerous = live.brute > 0 || (live.piglins > 0 && gold === 0) || live.piglins >= 8
  if ((!memory.enabled() || !risk.count) && !dangerous) { bot._ndBruteExit = null; return { mode: 'open', openCost: 0, coveredCost: 0, holdCost: 0, live, gold, ...risk } }
  const spots = memory.spots(bot).filter(s => Math.abs(s.y - exit.y) <= 8 && Math.hypot(s.x - exit.x, s.z - exit.z) < 16)
    .sort((a, b) => Math.hypot(a.x - exit.x, a.z - exit.z) - Math.hypot(b.x - exit.x, b.z - exit.z))
  const key = spots[0]?.id == null ? 'near' : String(spots[0].id)
  const state: ExitState = bot._ndBruteExit?.key === key ? bot._ndBruteExit : (bot._ndBruteExit = { key, since: clock.now(), failed: 0 })
  const items: any[] = bot.inventory.items()
  const tools: typeof import('./items') = require('./items')
  const uses = Math.max(0, ...items.filter(i => /_pickaxe$/.test(i.name)).map(i => tools.usesLeft(i)))
  const blocks = items.filter(i => /^(cobblestone|cobbled_deepslate|netherrack|blackstone|basalt|stone|dirt|andesite|diorite|granite|tuff)$/.test(i.name)).reduce((n, i) => n + i.count, 0)
  // Nominal 6 cells cost 12 pick swings; depletion and failed mouths have a finite price.
  const coveredCost = 6 + 24 / Math.max(1, uses) + 12 / Math.max(1, blocks) + state.failed * 16 + (uses < 2 || blocks < 2 ? 200 : 0) + (bot.entity.isInLava ? 1000 : 0)
  // W129/2: live visible threats price the open exit — brutes always hit; piglins/hoglins with armor are neutral
  // but a gap group (~20) with only partial armor still hurt; low HP multiplies everything.
  let threatCost = 0
  if (live.brute > 0) threatCost = 60
  if (live.piglins > 0 || live.hoglin > 0) {
    const base = gold > 0 ? 10 : 40
    threatCost = Math.max(threatCost, live.piglins >= 8 ? base + (gold >= 4 ? 0 : 15) : base)
  }
  const hpMul = hp <= 13 ? 3 : hp <= 16 ? 2 : 1
  const openCost = 1 + memory.penalty(bot, exit) * (hp <= 13 ? 12 : 4) + threatCost * hpMul
  // Elapsed waiting is a cost, never proof that the brute vanished. Lava/starvation change the comparison.
  // W167 (w166-l25-ne-run s4@40..44м): без кирок (uses < 2) закрытый выход невозможен (+200), и при 0 видимых брутов/врагов
  // бесконечное ожидание на одном месте запирало ReturnHomeForSupply на 4+ мин в BRUTE_MEMORY_REPLAN. После 2 спокойных
  // циклов наблюдения (>=16с тишины без живых брутов при полном хп >=16) цена дальнейшего простоя растёт и открывает осторожный выход.
  const elapsedHold = Math.max(0, clock.now() - state.since)
  const quietNoPickStall = uses < 2 && live.brute === 0 && (live.piglins === 0 || (gold > 0 && live.piglins < 8)) && hp >= 16 && elapsedHold >= 16000
    ? Math.floor((elapsedHold - 12000) / 2000) * 12
    : 0
  const holdCost = 8 + elapsedHold / 5000 + quietNoPickStall + (food <= 0 ? 200 : food < 6 ? 30 : 0) + (bot.entity.isInLava || exposed ? 1000 : 0)
  const mode = openCost <= Math.min(coveredCost, holdCost) ? 'risk' : coveredCost <= holdCost ? 'covered' : 'hold'
  return { mode, openCost, coveredCost, holdCost, live, gold, ...risk,
    seen: spots.map(s => ({ id: s.id, x: s.x, y: s.y, z: s.z, seenAt: s.seenAt, firstSeenAt: s.firstSeenAt })) }
}

export async function ensureShelterExit(session: any, ctl: any, toward?: Point, { knownShelter = false, exposed = false, exit = undefined }: any = {}) {
  const bot = session.bot
  if (!memory.enabled() || !bot?.entity || ctl?.aborted) return null
  // pearls mode=seek держит своё расстояние до брутов (20 бл. — прочь) и выходит к торговцам сам: «hold» в яме при бруте в 16–18
  // замораживал тело на 12 мин (nbk35-0528: goto и seek без единого пути, setGoal(null) из ожидания).
  if (bot._ndNoBruteHold) return null
  ctl ??= { aborted: false, onAbort: [] }
  if (!knownShelter && !exposed) {
    const fortify: typeof import('./fortify') = require('./fortify')
    if (!fortify.enclosure(bot, fortify.feetCell(bot), 'movement').sealed && !(require('./build') as typeof import('./build')).inPit(bot)) return null
  }
  const choice = assessExit(bot, exit, { exposed })
  if (choice.mode === 'open') return null
  console.log('[brute-memory] shelter exit', JSON.stringify(choice))
  if (choice.mode === 'risk') return null
  const from = bot.entity.position.clone()
  if (ctl?.aborted) return { deferred: true, mode: choice.mode, moved: 0, choice, stopped: 'прервано' }
  try { bot.pathfinder.setGoal(null) } catch {}
  bot.clearControlStates()
  if (choice.mode === 'hold') {
    const until = clock.now() + 8000
    while (!ctl?.aborted && (bot.health ?? 0) > 0 && clock.now() < until) {
      memory.observe(bot)
      const next = assessExit(bot, exit, { exposed })
      if (next.mode !== 'hold') break
      await (require('./movement') as typeof import('./movement')).sleep(250)
    }
    return { deferred: true, mode: choice.mode, moved: 0, choice }
  }
  const near = memory.spots(bot).filter(s => Math.abs(s.y - from.y) <= 8)
    .sort((a, b) => Math.hypot(a.x - from.x, a.z - from.z) - Math.hypot(b.x - from.x, b.z - from.z))[0]
  let dx = near ? from.x - near.x : (toward?.x ?? from.x + 1) - from.x
  let dz = near ? from.z - near.z : (toward?.z ?? from.z) - from.z
  if (Math.hypot(dx, dz) < .01) { dx = 1; dz = 0 }
  const length = Math.hypot(dx, dz)
  const candidates = [[dx / length, dz / length], [1, 0], [-1, 0], [0, 1], [0, -1]].map(([x, z]) => ({ x: from.x + x * 18, y: Math.floor(from.y), z: from.z + z * 18 }))
  // A second remembered brute can make "away from the nearest" the wrong side.
  // ND_BAST_BRUTE_EXIT=1: при равной опасности — ход к цели (toward), а не только прочь: прочь-и-обратно крутило путь у бастиона.
  const progress = (c: Point) => process.env.ND_BAST_BRUTE_EXIT === '1' && toward ? Math.hypot(c.x - toward.x, c.z - toward.z) / 18 : 0
  const target = candidates.sort((a, b) => memory.penalty(bot, a) + progress(a) - memory.penalty(bot, b) - progress(b))[0]
  // Existing visible-only closed bore seals each opening; it never has to climb back into the threat zone.
  const result = await (require('./nether-cover') as typeof import('./nether-cover')).closedBore(session, ctl, target,
    { maxSteps: 6, minY: Math.floor(from.y), deadline: clock.now() + 12000 })
  const moved = Math.hypot(bot.entity.position.x - from.x, bot.entity.position.z - from.z)
  if (!ctl?.aborted && moved < 1 && bot._ndBruteExit) bot._ndBruteExit.failed++
  return { deferred: true, mode: choice.mode, moved, choice, stopped: result.why, covered: result }
}

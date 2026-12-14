import { SIDES, gameClock, itemNamed, countItems, diffItems, equipBestTool, missingHarvestTool, toolBudget, toolShortfall, SWINGS_PER_LEVEL, spot, placeBlockAt, digUp, pickFiller, withTimeout, occupiedByEntity, sleep, xyz, travelXZ, inWater, findNearestLand, findSwimRoute, escapeWater, nearestHostile, HOSTILES, corridorShape, openSides, liveAttacker, RANGED, Vec3 } from './enter-shelter'
import { flat, looseOver, wet, looseLine, worldTop, pitCheck, openSky, seenBy, MOB_WATCH, shutOut, WALL_LIMIT, WALL_BLOCKS, behindWall, legLevels, FALLS, levelWord, hazardNear, hazardLine } from './recover-loot'
import { stepUpInto, dangerousNow, wallOff, whereToFight, WET_LIMIT, waterStop, outOfWater, ASIDE_LIMIT, eyeWet, waterNext, AGAIN_WONT_HELP } from './out-of-water'
let handClimb = false

const SOFT_HAND_BLOCKS = /^(dirt|grass_block|coarse_dirt|podzol|rooted_dirt|mud|sand|red_sand|gravel|clay|soul_sand|soul_soil|snow_block)$/

function digToolForSurface (bot, b) {
  try {
    const dc: typeof import('../mining/dig-core') = require('../mining/dig-core')
    return dc.equipBestDigTool(bot, b)
  } catch {
    return equipBestTool(bot, b)
  }
}

function handBreaks (bot, b) {
  if (!handClimb || !b) return false
  try {
    const t = b.digTime(null, false, false, false, [], bot.entity.effects)
    return Number.isFinite(t) && t <= 16000
  } catch { return false }
}

async function breakAt (bot, mcData, ctl, pos, deadline) {
  let dug = 0
  let last = null
  const fallingHere = () => bot.entities && (require('../endportal-descent') as typeof import('../endportal-descent')).fallingBlockNear(bot, pos, true)
  for (let tries = 0; tries < 6; tries++) {
    if (ctl.aborted) return { dug, reason: 'прервано' }
    if (gameClock.now() >= deadline) return { dug, reason: 'время вышло в забое' }

    const b = bot.blockAt(pos)
    if (!b) return { dug, reason: `мир на ${spot(pos)} не прогружен` }
    if (b.boundingBox === 'empty' && !/water|lava/.test(b.name)) {
      if (!fallingHere()) return { dug }
      await sleep(150)
      continue
    }
    if (/lava/.test(b.name)) return { dug, reason: `лава на ${spot(pos)}` }
    if (/water|bubble_column/.test(b.name)) return { dug, reason: `вода на ${spot(pos)}` }
    if (b.name === 'bedrock') return { dug, reason: `бедрок на ${spot(pos)}` }
    const noTool = missingHarvestTool(bot, b, mcData)
    if (noTool && !handBreaks(bot, b)) return { dug, reason: noTool }

    try {
      await digToolForSurface(bot, b)
      // A dig whose block update never arrives would eat the whole intent.
      await withTimeout(bot.dig(b), 20000, `${b.name} не ломается`)
      dug++
    } catch (e) {
      last = e
      // We stopped waiting, mineflayer did not: it keeps a swing interval
      // running and targetDigBlock set until the block update finally lands.
      try { bot.stopDigging() } catch {}
    }
    await sleep(120) // let a falling column settle before re-reading it
  }
  // The sixth swing lands after the last re-read, so the loop can fall out of
  const left = bot.blockAt(pos)
  if (left && left.boundingBox === 'empty' && !/water|lava/.test(left.name)) {
    return fallingHere() ? { dug, reason: `над ${spot(pos)} ещё сыплется блок` } : { dug }
  }
  return { dug, reason: `${left ? left.name : 'блок'} на ${spot(pos)} не поддаётся${last ? ': ' + last.message : ''}` }
}

async function stairStep (bot, mcData, ctl, feet, dir, deadline, guard = null) {
  const ahead = feet.plus(dir)
  const stand = ahead.offset(0, 1, 0)
  // Three blocks, not two. The body is 1.8 tall and a jump lifts it 1.25, so
  const cells = [feet.offset(0, 2, 0), ahead.offset(0, 2, 0), stand]

  // The whole route is read before the first swing, so a direction that cannot
  // work costs no time and leaves no half-dug hole behind.
  for (const pos of cells) {
    const b = bot.blockAt(pos)
    if (!b) return { dug: 0, reason: `мир на ${spot(pos)} не прогружен` }
    if (b.name === 'bedrock') return { dug: 0, reason: `бедрок на ${spot(pos)}` }
    const risk = wet(bot, pos)
    if (risk) return { dug: 0, reason: risk }
    // Asked here and not after six failed swings, because of which cell this
    const loose = looseOver(bot, pos)
    if (loose) return { dug: 0, reason: looseLine(loose) }
    if (b.boundingBox !== 'empty') {
      const noTool = missingHarvestTool(bot, b, mcData)
      if (noTool && !handBreaks(bot, b)) return { dug: 0, reason: noTool }
    }
  }
  const under = bot.blockAt(ahead)
  if (!under) return { dug: 0, reason: `мир на ${spot(ahead)} не прогружен` }
  if (under.boundingBox !== 'block' && !pickFiller(bot)) {
    return { dug: 0, reason: 'ступеньку не на что положить, и строить нечем' }
  }

  let dug = 0
  for (const pos of cells) {
    // Before the swing, not after: a swing takes seconds and the answer to a
    // mob arriving is a block, which takes a tenth of one.
    const hpNow = aliveHp(bot.health ?? 20)
    if (hpNow <= 4) return { dug, reason: `здоровья ${hpNow} — критически мало, бросаю ступеньку` }
    const seen = guard && guard()
    if (seen) return { dug, mob: seen, reason: `${seen.who.name} подошёл на ${Math.round(seen.dist)} — бросаю ступеньку` }
    const cut = await breakAt(bot, mcData, ctl, pos, deadline)
    dug += cut.dug
    if (cut.reason) return { dug, reason: cut.reason }
  }

  // The step has to hold weight: a hole under the foot is a fall back down a
  // shaft we have already paid for once.
  let floor = bot.blockAt(ahead)
  // A wall torch from lighting this corridor on the way down has no collision
  if (floor && floor.boundingBox === 'empty' && !/water|lava|bubble_column|air$/.test(floor.name)) {
    try {
      await equipBestTool(bot, floor)
      await withTimeout(bot.dig(floor), 5000)
      await sleep(150)
    } catch {
      try { bot.stopDigging() } catch {}
    }
    floor = bot.blockAt(ahead)
  }
  if (!floor || floor.boundingBox !== 'block') {
    const laid = await placeBlockAt(bot, ahead, { timeoutMs: 4000 })
    if (!laid.ok) return { dug, reason: `ступеньку не положить: ${laid.reason}` }
  }

  // The first jump often clips the corner of the block we just broke; a second
  for (let tries = 0; tries < 2; tries++) {
    if (ctl.aborted) return { dug, reason: 'прервано' }
    if (gameClock.now() >= deadline) return { dug, reason: 'время вышло на ступеньке' }
    if (await stepUpInto(bot, ctl, stand)) return { ok: true, dug }
  }
  return { dug, reason: `не смог шагнуть на ${spot(stand)}` }
}

async function sideStep (bot, mcData, ctl, deadline, away, preferMineableCeiling = false) {
  const feet = bot.entity.position.floored()
  let dug = 0
  // Furthest from the hazard first; a bearing that walks into it is not an
  // escape, and one that walks back is how a bot paces between two squares.
  const ceilHard = (d) => {
    if (!preferMineableCeiling) return 0
    const to = feet.plus(d)
    for (const h of [2, 3]) {
      const b = bot.blockAt(to.offset(0, h, 0))
      if (b && b.boundingBox !== 'empty' && (b.name === 'bedrock' || (missingHarvestTool(bot, b, mcData) && !handBreaks(bot, b)))) return 1
    }
    return 0
  }
  const order = SIDES.slice().sort((a, b) => (ceilHard(a) - ceilHard(b)) || (flat(feet.plus(b), away) - flat(feet.plus(a), away)))
  for (const d of order) {
    if (ctl.aborted || gameClock.now() >= deadline) break
    const to = feet.plus(d)
    if (flat(to, away) <= flat(feet, away)) continue
    // The height has to survive the move: this is a detour, not a descent, and
    const floor = bot.blockAt(to.offset(0, -1, 0))
    if (!floor || floor.boundingBox !== 'block') continue

    // The square we step into has to be one the climb can actually use, and
    if (looseOver(bot, to.offset(0, 2, 0))) continue
    const cells = [to, to.offset(0, 1, 0)]
    let refused = false
    for (const pos of cells) {
      const b = bot.blockAt(pos)
      if (!b || b.name === 'bedrock' || wet(bot, pos)) { refused = true; break }
      if (looseOver(bot, pos)) { refused = true; break }
      if (b.boundingBox !== 'empty' && missingHarvestTool(bot, b, mcData) && !handBreaks(bot, b)) { refused = true; break }
    }
    if (refused) continue

    for (const pos of cells) {
      const cut = await breakAt(bot, mcData, ctl, pos, deadline)
      dug += cut.dug
      if (cut.reason) { refused = true; break }
    }
    if (refused) continue
    // stepUpInto with a target at our own height is a plain walk — the jump it
    // holds is stopped by the ceiling we deliberately did not cut.
    if (await stepUpInto(bot, ctl, to)) return { ok: true, dug }
  }
  return { ok: false, dug }
}

async function surface (session, ctl, p: any = {}) {
  handClimb = !!p.hand
  const bot = session.bot
  const previous = bot._ndOwSurfaceRecovering
  const recovering = !!p.recover && process.env.ND_OW_SURFACE_RECOVER === '1' &&
    String(bot.game?.dimension || 'overworld').replace(/^minecraft:/, '') === 'overworld'
  if (recovering) bot._ndOwSurfaceRecovering = true
  try { return await surfaceBody(session, ctl, p) } finally {
    handClimb = false
    if (recovering) bot._ndOwSurfaceRecovering = previous
  }
}

// Подъём (surfaceBody): прежние `let` и константы вызова — поля объекта c (Climb), прежние внутренние стрелки
// (arrived, watch, dealWith) — функции с c первым аргументом. Уровень подъёма — climbLevel (шаги по порядку прежнего
// тела цикла: 'next' — следующий уровень, 'stop' — конец подъёма), ответ — climbReport.
interface Climb {
  session: any
  ctl: any
  bot: any
  mcData: any
  top: number
  wantY: number | null
  budgetSeconds: number
  deadline: number
  preferPillar: boolean
  recover: boolean
  from: any
  startY: number
  before: any
  stairs: number
  pillar: number
  aside: number
  dug: number
  stopped: any
  dir: any
  walls: any[]
  noGo: any
  met: any[]
  trail: any[]
  passed: Set<any>
  outflanked: any
  standingUseless: any
  worn: any
  wetMoves: number
  wetRun: number
  plugs: any[]
  swum: number
  handGathered: boolean
  lateralMoves: number
  lateralVisited: Set<string>
  startHp: number
  lastHp: number
}
type Turn = 'next' | 'stop' | undefined

async function surfaceBody (session, ctl, { targetY = null, timeoutSeconds = 240, preferPillar = false, recover = false }: any = {}) {
  const c = openClimb(session, ctl, { targetY, timeoutSeconds, preferPillar, recover })
  const { bot } = c
  ctl.onAbort.push(() => {
    try { bot.clearControlStates() } catch {}
    try { bot.stopDigging() } catch {}
  })
  // The world is 384 blocks tall. Past that this is not a climb any more, it is
  for (let level = 0; level < 400 && (!arrived(c) || inWater(bot)); level++) {
    if (await climbLevel(c) === 'stop') break
  }
  return climbReport(c)
}

function openClimb (session, ctl, { targetY, timeoutSeconds, preferPillar, recover }): Climb {
  const bot = session.bot
  const mcData = session.mcData
  const top = worldTop(bot)
  // The same trap clampDepth guards against: the brain fills optional JSON
  const wantY = targetY === null || targetY === undefined ? null : Math.round(Number(targetY))
  if (wantY !== null && !Number.isFinite(wantY)) throw new Error(`это не высота: ${targetY}`)
  const budgetSeconds = Math.max(10, Math.min(600, Math.round(Number(timeoutSeconds)) || 240))
  const deadline = gameClock.now() + budgetSeconds * 1000

  const from = xyz(bot.entity.position)
  const startY = bot.entity.position.y
  const before = countItems(bot)
  return {
    session, ctl, bot, mcData, top, wantY, budgetSeconds, deadline, preferPillar, from, startY, before,
    recover: !!recover && process.env.ND_OW_SURFACE_RECOVER === '1' &&
      String(bot.game?.dimension || 'overworld').replace(/^minecraft:/, '') === 'overworld',
    stairs: 0, pillar: 0, aside: 0, dug: 0, stopped: null, dir: null,
    // Walls this call built, and the bearing they stand on. Both outlive the
    walls: [], noGo: null,
    // Every mob this call had to answer for, and what the answer was. walls says
    met: [],
    // The cells the body stood in before each successful step, newest last. Four
    trail: [],
    // Ids of creatures this call looked at, could not wall off, and walked past
    passed: new Set(),
    // The screen that the creature which stopped this call walked round, if it
    outflanked: null,
    // The same mistake the other way round: blocks of the failed wall that went
    standingUseless: null,
    // The tool refusal has to reach the note: it is not AGAIN_WONT_HELP (a craft
    worn: null,
    // What the water cost this call, for the answer: moves made, cells plugged
    wetMoves: 0,
    // Moves since the last level gained. The limit is on these: a long climb that
    // cuts into three separate leaks and shuts each one has not been refused once.
    wetRun: 0, plugs: [], swum: 0,
    handGathered: false, lateralMoves: 0, lateralVisited: new Set<string>(),
    startHp: aliveHp(bot.health ?? 20), lastHp: aliveHp(bot.health ?? 20)
  }
}

// Out of the hole ends the climb whatever targetY said. The brain passes
const arrived = (c: Climb) => {
  const { bot, top, wantY } = c
  const feet = bot.entity.position.floored()
  // Дно оврага тоже видит небо и имеет две открытые стороны. Автовыход идёт
  // до ранее наблюдённого местного яруса, переданного вызывающим в targetY.
  if (c.recover && wantY !== null) return feet.y >= wantY
  return surfaceExit(bot, feet, top) || (wantY !== null && feet.y >= wantY)
}

export function surfaceExit (bot, feet = bot.entity.position.floored(), top = worldTop(bot)) {
  if (pitCheck(bot, feet, top).out) return true
  // Небо над головой и не меньше двух открытых сторон (пусто и на уровне ног,
  if (openSky(bot, feet, top)) {
    let open = 0
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const a = bot.blockAt(feet.offset(dx, 0, dz))
      const b = bot.blockAt(feet.offset(dx, 1, dz))
      if (a && b && a.boundingBox === 'empty' && b.boundingBox === 'empty' && !/lava/.test(a.name)) open++
    }
    if (open >= 2) return true
  }
  return false
}

const stillScenery = (c: Climb, e) => {
  const { session, bot, passed } = c
  if (!passed.has(e.id)) return false
  return !dangerousNow(session, { who: e, dist: e.position.distanceTo(bot.entity.position) })
}

// One question, asked from three places: the top of the level, between the
const watch = (c: Climb) => seenBy(c.bot, MOB_WATCH,
  e => stillScenery(c, e) || c.walls.some(w => shutOut(c.bot, w, e)))

// Everything that happens when the watch answers. Lives out here because the
const dealWith = async (c: Climb, mob) => {
  const { session, ctl, bot, walls, met, passed, trail } = c
  // Two numbers, and the second is the one that decides. combat measured the
  const seen: any = {
    who: mob.who.name,
    dist: Math.round(mob.dist),
    y: Math.floor(bot.entity.position.y),
    seen: mob.seen || 1,
    reach: openSides(bot, 2).length
  }
  met.push(seen)
  const spent = walls.reduce((n, w) => n + w.blocks, 0)
  const wall: any = walls.length >= WALL_LIMIT || spent >= WALL_BLOCKS
    ? { ok: false, why: `за этот вызов я уже поставил ${walls.length} стены (${spent} бл.), а он всё равно меня видит — дальше это просто пустой рюкзак` }
    : await wallOff(session, ctl, mob)
  // A wall that did not close the line is still blocks in the world — on the
  if (!wall.ok && wall.placed) seen.built = { blocks: wall.placed, at: wall.cells.map(xyz) }
  if (!wall.ok) {
    // The wall is gone as an option; now the question is whether this thing
    const danger = dangerousNow(session, mob)
    if (!danger) {
      seen.what = 'мимо'
      seen.why = wall.why
      passed.add(mob.who.id)
      return true
    }
    seen.danger = danger
    seen.what = 'не закрылся'
    // The reason, not just the verdict. «не закрылся» on its own cost a whole
    const round = walls.find(w => w.id === mob.who.id && /заслон/.test(w.kind) && !behindWall(bot, w, mob.who))
    if (round) c.outflanked = round
    if (seen.built) c.standingUseless = seen.built
    // «Вокруг открыто» only where it is: once the climb is on its own
    seen.why = round
      ? `обошёл мой ${round.kind} на ${spot(round.cell)}: заслон закрывает линию, а не дорогу` +
        `${seen.reach >= 2 ? `, а вокруг открыто, сторон ${seen.reach}` : ''}; ${wall.why}`
      : wall.why
    c.stopped = `${mob.who.name} в ${Math.round(mob.dist)} блоках и видит меня — спиной к нему на лестницу не полезу; ${seen.why}. ` +
      `Вижу таких ${seen.seen}, дотянуться разом могут ${seen.reach}. ${whereToFight(trail, seen.reach, seen.seen, mob.who.name)}`
    return false
  }
  seen.what = wall.wall.kind
  walls.push(wall.wall)
  // A staircase cuts the square ahead of it before anything else, so the
  c.noGo = new Vec3(wall.wall.step.dx, 0, wall.wall.step.dz)
  if (c.dir && c.dir.equals(c.noGo)) c.dir = null
  return true
}

// Один уровень подъёма — шаги по порядку прежнего тела цикла.
async function climbLevel (c: Climb): Promise<Turn> {
  const { session, ctl, bot, deadline } = c
  if (ctl.aborted) { c.stopped = 'прервано'; return 'stop' }
  if (gameClock.now() >= deadline) { c.stopped = 'время вышло'; return 'stop' }

  // Ahead of health, ahead of the pickaxe and ahead of the mob — and this
  if (inWater(bot)) return wetLevel(c)

  let health = aliveHp(bot.health ?? 20)
  const tookDamage = health < c.lastHp || health < c.startHp
  c.lastHp = health
  const actionsMod: typeof import('.././actions') | null = health <= 6 ? (() => { try { return require('.././actions') } catch { return null } })() : null
  const meal = health <= 6 && session.mcData?.foodsByName && typeof actionsMod?.bestFood === 'function'
    ? (() => { try { return actionsMod.bestFood(bot, session.mcData) } catch { return null } })()
    : null
  // При хп <= 6 и неполной сытости безопасно перекусить переносимой едой до оценки остановки (W14-2c, Slot 2).
  if (health <= 6 && meal && (bot.food ?? 20) < 20 && !watch(c) && typeof actionsMod?.eat === 'function') {
    try { await actionsMod.eat(session, {}) } catch {}
    if (ctl.aborted) { c.stopped = 'прервано'; return 'stop' }
    health = aliveHp(bot.health ?? 20)
    c.lastHp = health
  }
  // Критически мало хп (<= 4 в любой момент, или <= 6 после полученного урона в пещере):
  // не лезть вслепую на крипера/мобов, а чисто остановить подъём с low-HP статусом (W14-2c, Slot 2).
  if (health <= 4) { c.stopped = `здоровья ${health} — критически мало, дальше не лезу`; return 'stop' }
  if (health <= 6 && tookDamage) { c.stopped = `здоровья ${health} после урона — дальше не лезу`; return 'stop' }
  // Стоять внизу на малом хп имеет смысл, только если оно вернётся: сытость
  const canHeal = (bot.food ?? 20) >= 18 || !!meal
  if (health < 6 && canHeal) { c.stopped = `здоровья ${health} — дальше не лезу`; return 'stop' }

  if (c.recover) {
    const mob = watch(c)
    if (mob) return await dealWith(c, mob) ? 'next' : 'stop'
    const step = visibleSurfaceStep(bot)
    const was = bot.entity.position.y
    if (step && await stepUpInto(bot, ctl, step)) {
      if (bot.entity.position.y - was >= .9) { c.stairs++; c.wetRun = 0 }
      return 'next'
    }
    if (ctl.aborted) { c.stopped = 'прервано'; return 'stop' }
    if (gameClock.now() >= deadline) { c.stopped = 'время вышло'; return 'stop' }
  }

  const leg = toolLeg(c)
  if (!leg) return 'stop'
  const { fastPillar } = leg
  const mob = watch(c)
  if (mob) {
    if (!(await dealWith(c, mob))) return 'stop'
    return 'next'
  }
  // Быстрый выход из одноразовой шахты: один новый блок над головой вместо
  if (fastPillar) {
    const turn = await fastPillarUp(c)
    if (turn) return turn
  }
  const { turn, why } = await stairsUp(c)
  if (turn) return turn
  // Four directions of swinging can eat the rest of the budget on their own,
  // and the pillar below would then spend it twice over.
  if (ctl.aborted) { c.stopped = 'прервано'; return 'stop' }
  if (gameClock.now() >= deadline) { c.stopped = 'время вышло'; return 'stop' }

  // Nowhere to cut a step. The pillar costs a block a level and any hit
  const blocked = why.find(w => /лава|вода/.test(w)) || why.find(w => /сыплется/.test(w)) || why[0] || 'некуда'
  const feet = bot.entity.position.floored()
  const aside = await stepAside(c, blocked, feet)
  if (aside) return aside
  return pillarUp(c, blocked, feet)
}

// Только уже видимые опоры: короткая ровная площадка перед естественной
// ступенью дешевле расхода блоков столбом. Клетки за стеной в поиск не входят.
function visibleSurfaceStep (bot) {
  const { bodyClear, supportAt }: typeof import('../navigation/geometry') = require('../navigation/geometry')
  const { visibleLanding }: typeof import('../navigation/parkour/model') = require('../navigation/parkour/model')
  const start = bot.entity.position.floored()
  const queue: Array<{ cell: any; first: any }> = [{ cell: start, first: null }]
  const seen = new Set([`${start.x},${start.z}`])
  for (let i = 0; i < queue.length && i < 64; i++) {
    const { cell, first } = queue[i]
    for (const dir of SIDES) {
      for (const dy of [1, 0]) {
        const to = cell.plus(dir).offset(0, dy, 0)
        const key = `${to.x},${to.z}`
        if (seen.has(key) || flat(to, start) > 6) continue
        const centre = to.offset(.5, 0, .5)
        if (!supportAt(bot, centre, .04) || !bodyClear(bot, centre) || !visibleLanding(bot, centre)) continue
        if (dy && !bodyClear(bot, cell.offset(.5, 1, .5))) continue
        const next = first || to
        if (to.y > start.y) return next
        seen.add(key)
        queue.push({ cell: to, first: next })
      }
    }
  }
  return null
}

const DRY_STEP_UNBREAKABLE = /^(bedrock|obsidian|crying_obsidian|reinforced_deepslate|barrier|end_portal_frame|spawner)$/

// W167 (w166-l3-fullrun s2@55..150m 95m stuck + s4@69.2m drowned): in an underground water pocket where
// jumpOutOfFluid fails ("нет низкой грани для выхода из воды") because adjacent cave walls occupy y+1/y+2,
// carve a dry 1x2 step alcove into the fastest non-flooded side wall (y+1, y+2), place a floor at y if needed,
// and step/climb out of the water onto dry rock (works both with pickaxes and bare-handed!).
async function carveDryWaterStep (c: Climb): Promise<boolean> {
  const { ctl, bot, deadline } = c
  if (ctl.aborted || gameClock.now() >= deadline || !bot?.entity?.position || typeof bot.blockAt !== 'function') return false
  const feet = bot.entity.position.floored()
  const isFluid = (b: any) => !!b && /water|bubble_column|lava/.test(b.name || '')
  const dryDigMs = (b: any): number => {
    if (!b || b.boundingBox === 'empty') return 0
    if (DRY_STEP_UNBREAKABLE.test(b.name || '') || isFluid(b)) return Infinity
    try {
      const tools: typeof import('../tools') = require('../tools')
      if (typeof tools?.bestFor === 'function') {
        const g = Object.create(bot)
        g.entity = Object.create(bot.entity)
        g.entity.onGround = true
        g.entity.isInWater = false
        const r = tools.bestFor(g, b)
        if (r && Number.isFinite(r.ms)) return r.ms
      }
    } catch {}
    try {
      const t = b.digTime(null, false, false, false, [], bot.entity.effects)
      if (Number.isFinite(t)) return t
    } catch {}
    return Infinity
  }
  const alcoveSafe = (pos: any): boolean => {
    for (const off of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]]) {
      const nb = pos.offset(off[0], off[1], off[2])
      if (nb.x === feet.x && nb.z === feet.z && (nb.y === feet.y || nb.y === feet.y + 1)) continue
      if (isFluid(bot.blockAt(nb))) return false
    }
    return true
  }
  const hasFiller = !!pickFiller(bot, { steady: true })
  const cands: Array<{ d: any; floorPos: any; alc1: any; alc2: any; floorSolid: boolean; ms: number }> = []
  for (const d of SIDES) {
    const floorPos = feet.plus(d)
    const alc1 = floorPos.offset(0, 1, 0)
    const alc2 = floorPos.offset(0, 2, 0)
    const fb = bot.blockAt(floorPos)
    const b1 = bot.blockAt(alc1)
    const b2 = bot.blockAt(alc2)
    if (!fb || !b1 || !b2) continue
    if (isFluid(b1) || isFluid(b2)) continue
    if (!alcoveSafe(alc1) || !alcoveSafe(alc2)) continue
    const floorSolid = fb.boundingBox === 'block' && !isFluid(fb)
    if (!floorSolid) {
      if (!hasFiller || /lava|fire|cobweb/.test(fb.name || '')) continue
      const under = bot.blockAt(floorPos.offset(0, -1, 0))
      if (!under || under.boundingBox !== 'block') continue
    }
    const ms1 = dryDigMs(b1)
    const ms2 = dryDigMs(b2)
    // Allow up to 20s dry dig total (handles both pickaxe <2s and bare-handed stone ~15s when trapped in water).
    if (!Number.isFinite(ms1 + ms2) || ms1 + ms2 > 20000) continue
    cands.push({ d, floorPos, alc1, alc2, floorSolid, ms: ms1 + ms2 })
  }
  cands.sort((a, b) => (Number(b.floorSolid) - Number(a.floorSolid)) || (a.ms - b.ms))
  for (const cand of cands) {
    if (ctl.aborted || gameClock.now() >= deadline) break
    let ok = true
    for (const pos of [cand.alc1, cand.alc2]) {
      if (ctl.aborted || gameClock.now() >= deadline) { ok = false; break }
      const b = bot.blockAt(pos)
      if (!b || b.boundingBox === 'empty') continue
      try {
        await digToolForSurface(bot, b)
        const leftMs = Math.max(2000, Math.min(25000, deadline - gameClock.now()))
        await withTimeout(bot.dig(b), leftMs, `${b.name} не ломается`)
        c.dug++
        await sleep(100)
      } catch {
        try { bot.stopDigging() } catch {}
        ok = false
        break
      }
      const after = bot.blockAt(pos)
      if (after && after.boundingBox === 'block') { ok = false; break }
    }
    if (!ok || ctl.aborted) continue
    const fbNow = bot.blockAt(cand.floorPos)
    if (!fbNow || fbNow.boundingBox !== 'block') {
      const laid = await placeBlockAt(bot, cand.floorPos, { steady: true, honest: true, timeoutMs: 1200, ctl })
      if (!laid.ok) continue
    }
    if (await stepUpInto(bot, ctl, cand.alc1) && !inWater(bot)) {
      c.aside++
      c.wetRun = 0
      c.dir = null
      return true
    }
    if (hasFiller && !ctl.aborted) {
      const up = await digUp(bot, ctl, { blocks: 1, mcData: null, tower: true })
      c.dug += up.dug || 0
      if (!inWater(bot)) {
        c.pillar++
        c.wetRun = 0
        c.dir = null
        return true
      }
    }
  }
  return false
}

// В воде: выбраться — и дальше подъём; вылезал слишком часто без подъёма — стоп.
async function wetLevel (c: Climb): Promise<Turn> {
  const { ctl, bot, deadline, plugs } = c
  if (c.wetRun >= WET_LIMIT) {
    c.stopped = waterStop(bot, [`вылезал из воды ${c.wetRun} раза подряд, не поднявшись ни на уровень, а она снова на мне`])
    return 'stop'
  }
  c.wetMoves++
  c.wetRun++
  const w = await outOfWater(bot, ctl, deadline)
  plugs.push(...(w.plugged || []))
  c.swum += w.swam || 0
  if (w.ok) return 'next'
  if (ctl.aborted) { c.stopped = 'прервано'; return 'stop' }
  if (gameClock.now() >= deadline) { c.stopped = 'время вышло'; return 'stop' }
  // W163 (w162-l3-fullrun s1@54..150m: 96m stuck in water pocket (96,53,14) with 307 blocks and 0 pickaxes):
  // when escapeWater leaves head breathing in air (no swim shore reachable) and we carry solid filler blocks,
  // pillar 1 block up out of the water via digUp/towerUp (native jumpOutOfFluid) instead of looping waterStop!
  if ((w as any).breathing && pickFiller(bot, { steady: true })) {
    const up = await digUp(bot, ctl, { blocks: 1, mcData: handClimb ? null : c.mcData, tower: true })
    c.dug += up.dug || 0
    if (!inWater(bot)) { c.pillar++; c.wetRun = 0; return 'next' }
    if (up.stopped) w.tried.push(`столб из воды: ${up.stopped}`)
  }
  // W167 (w166 s2@55..150m + s4@69.2m): jumpOutOfFluid failed ("нет низкой грани для выхода из воды") or
  // overhead ceiling blocked swimming -> carve a dry 1x2 side step alcove into the adjacent wall and step out!
  if (!ctl.aborted && gameClock.now() < deadline && await carveDryWaterStep(c)) return 'next'
  c.stopped = waterStop(bot, w.tried)
  return 'stop'
}

// Честная проверка: есть ли реально видимый (по лучу видимости, без рентгена) верстак в пределах radius.
function hasVisibleReachableTable (bot, radius = 6) {
  if (!bot?.entity?.position || typeof bot.blockAt !== 'function') return false
  const feet = bot.entity.position.floored()
  let pickMod: typeof import('.././pick') | null = null
  try { pickMod = require('.././pick') } catch {}
  for (let dy = -2; dy <= 3; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      for (let dz = -radius; dz <= radius; dz++) {
        if (dx * dx + dy * dy + dz * dz > radius * radius) continue
        const pos = feet.offset(dx, dy, dz)
        const b = bot.blockAt(pos)
        if (!b || b.name !== 'crafting_table') continue
        if (pickMod && typeof pickMod.blockAim === 'function') {
          if (pickMod.blockAim(bot, pos, { range: radius })) return true
        }
      }
    }
  }
  return false
}

// Кирка на этот отрезок: быстрый столб или лестница; не хватит — стоп (итог null), иначе — быстрый ли столб.
function toolLeg (c: Climb): { fastPillar: any } | null {
  const { bot, mcData, deadline, wantY, preferPillar, noGo } = c
  // The climb is what the reserve exists for, so nothing is held back here:
  const feetY = bot.entity.position.floored().y
  const legWant = legLevels(deadline, wantY, feetY)
  const column = bot.entity.position.floored()
  const overheadAir = [2, 3].every(h => bot.blockAt(column.offset(0, h, 0))?.boundingBox === 'empty')
  const columnSafe = !noGo && pickFiller(bot, { steady: true }) &&
    !wet(bot, column.offset(0, 2, 0)) && !wet(bot, column.offset(0, 3, 0)) &&
    !looseOver(bot, column.offset(0, 2, 0)) && !looseOver(bot, column.offset(0, 3, 0)) &&
    // digUp also removes feet+3 for the jump. Even one falling block on that
    // support drops into our own head; stairs clear the future square instead.
    !FALLS.has(bot.blockAt(column.offset(0, 4, 0))?.name) &&
    [2, 3].every(h => {
      const b = bot.blockAt(column.offset(0, h, 0))
      return b && b.name !== 'bedrock' && !FALLS.has(b.name)
    })
  const fastPillar = (preferPillar || (handClimb && overheadAir && toolBudget(bot, 'pickaxe') <= 0)) && columnSafe
  // W15-2 (Slot 4): при явном hand:true не отказываемся из-за отсутствия кирки — лезем руками или столбом.
  if (handClimb) return { fastPillar }
  // Открытая колонна не требует кирки: под ногами есть собственный блок,
  // а пустой просвет уже проверен. На следующий уровень геометрия читается снова.
  if (c.recover && fastPillar && overheadAir) return { fastPillar }
  const swingsPerLevel = fastPillar ? 1 : SWINGS_PER_LEVEL
  const short = toolShortfall(bot, mcData, {
    need: legWant * swingsPerLevel + (fastPillar ? 1 : 0),
    reserve: 0,
    onlyIfFixable: true
  })
  // W15-2: не обрываем подъём из-за x-ray «верстак рядом», если верстак на деле не виден и недосягаем.
  if (short && !(/верстак рядом/.test(short) && !hasVisibleReachableTable(bot, 6))) {
    // «Останавливаюсь заранее» is right and it is not enough. Measured twice:
    const left = toolBudget(bot, 'pickaxe')
    const afford = Number.isFinite(left) ? Math.floor(Math.max(0, left) / swingsPerLevel) : 0
    c.stopped = afford > 0
      ? `${short} Но встать намертво тоже нельзя: на остатке я пройду ещё ~${afford} ${levelWord(afford)} из ${legWant} — позови mc_surface с targetY=${feetY + afford}, столько я вырублю без починки.`
      : `${short} На подъём не осталось ни одного уровня — без новой кирки я отсюда не сдвинусь вообще.`
    c.worn = c.stopped
    return null
  }
  return { fastPillar }
}

function handColumnOk (bot, mcData, feet) {
  for (const h of [2, 3]) {
    const b = bot.blockAt(feet.offset(0, h, 0))
    if (!b || b.boundingBox === 'empty') continue
    const noTool = typeof missingHarvestTool === 'function' ? missingHarvestTool(bot, b, mcData) : null
    if (noTool && !handBreaks(bot, b)) return false
  }
  return true
}

async function fastPillarUp (c: Climb): Promise<Turn> {
  const { ctl, bot, mcData, deadline } = c
  const feet = bot.entity.position.floored()
  const digMcData = handClimb && handColumnOk(bot, mcData, feet) ? null : mcData
  const was = bot.entity.position.y
  const up = await digUp(bot, ctl, { blocks: 1, mcData: digMcData, tower: true, guard: () => watch(c) })
  c.dug += up.dug
  if (bot.entity.position.y - was >= 0.9) { c.pillar++; c.wetRun = 0; return 'next' }
  if (ctl.aborted) { c.stopped = 'прервано'; return 'stop' }
  if (gameClock.now() >= deadline) { c.stopped = 'время вышло'; return 'stop' }
  return undefined
}

// Ступенька по сторонам света; итог — 'next'/'stop' или почему ни одна не вышла.
async function stairsUp (c: Climb): Promise<{ turn: Turn, why: any[] }> {
  const { ctl, bot, mcData, deadline, noGo, trail } = c
  // Stick to the direction that worked last time: a staircase that changes
  let usable = SIDES
  if (noGo) {
    // Picked out of SIDES rather than negated, so every bearing in the list
    const away = SIDES.find(d => d.x === -noGo.x && d.z === -noGo.z)
    usable = [away, ...SIDES.filter(d => !d.equals(noGo) && d !== away)]
  }
  const dir = c.dir
  const order = dir && usable.some(d => d.equals(dir))
    ? [dir, ...usable.filter(d => !d.equals(dir))]
    : usable
  const why = []
  let moved = false
  let intruder = null

  for (const d of order) {
    if (ctl.aborted || gameClock.now() >= deadline) break
    // The body is read again for every direction. A step that failed held
    const step = await stairStep(bot, mcData, ctl, bot.entity.position.floored(), d, deadline, () => watch(c))
    c.dug += step.dug
    const hpAfter = aliveHp(bot.health ?? 20)
    if (hpAfter <= 4 || (hpAfter <= 6 && (hpAfter < c.lastHp || hpAfter < c.startHp))) {
      c.lastHp = hpAfter
      c.stopped = hpAfter <= 4 ? `здоровья ${hpAfter} — критически мало, дальше не лезу` : `здоровья ${hpAfter} после урона — дальше не лезу`
      return { turn: 'stop', why }
    }
    if (step.ok) {
      trail.push(bot.entity.position.floored().offset(-d.x, -1, -d.z))
      if (trail.length > 4) trail.shift()
      c.dir = d; c.stairs++; c.wetRun = 0; moved = true; break
    }
    // A step dropped because something walked into view is not a bearing that
    if (step.mob) { intruder = step.mob; break }
    why.push(step.reason)
  }
  if (intruder) {
    if (!(await dealWith(c, intruder))) return { turn: 'stop', why }
    return { turn: 'next', why }
  }
  if (moved) return { turn: 'next', why }
  return { turn: undefined, why }
}

// Ступеньки не вышли из-за лавы/воды или сыплющегося сверху — шаг в сторону от опасного места.
async function stepAside (c: Climb, blocked, feet): Promise<Turn> {
  const { ctl, bot, mcData, deadline } = c
  // Refused up by a hazard on every bearing AND on the pillar means the block
  const hazard = /лава|вода/.test(blocked)
    ? (hazardNear(bot, feet.offset(0, 2, 0)) || hazardNear(bot, feet.offset(0, 3, 0)))
    : null
  if (hazard) {
    if (c.aside >= ASIDE_LIMIT) {
      c.stopped = `${hazardLine(hazard)}; отошёл на ${c.aside} и всё равно упираюсь`
      return 'stop'
    }
    const off = await sideStep(bot, mcData, ctl, deadline, hazard.position)
    c.dug += off.dug
    if (!off.ok) { c.stopped = `${hazardLine(hazard)}, и в сторону не отойти`; return 'stop' }
    c.aside++
    c.dir = null // the bearing that worked under the old column means nothing here
    return 'next'
  }

  // Loose overhead is the lava case with a different material and exactly the
  const loose = looseOver(bot, feet.offset(0, 2, 0)) || looseOver(bot, feet.offset(0, 3, 0))
  if (loose) {
    if (c.aside >= ASIDE_LIMIT) {
      c.stopped = `${looseLine(loose)}; отошёл на ${c.aside} и всё ещё под сыпучим — уведи меня mc_goto блоков на ${ASIDE_LIMIT + 2} в сторону и зови подъём оттуда`
      return 'stop'
    }
    // Away from our own square: a column directly overhead has no direction
    const off = await sideStep(bot, mcData, ctl, deadline, feet)
    c.dug += off.dug
    if (!off.ok) {
      c.stopped = `${looseLine(loose)}, и в сторону не отойти: ` +
        (pickFiller(bot)
          ? `вокруг то же сыпучее или шагнуть некуда — уведи меня mc_goto блоков на ${ASIDE_LIMIT + 2} в сторону и зови оттуда`
          : 'и блоков нет — ни отойти, ни подпереть')
      return 'stop'
    }
    c.aside++
    c.dir = null // the bearing that worked under the old column means nothing here
    return 'next'
  }

  // W166 (w165-l3-fullrun s2@69m): unmineable ore directly overhead (e.g. redstone_ore / deepslate_redstone_ore
  // with wooden/stone pickaxe) stalls both stairs and pillar on the same column; sidestep 1-2 blocks into a
  // mineable column instead of failing surface and breaking pickaxes.
  const hardOver = [2, 3].some(h => {
    const b = bot.blockAt(feet.offset(0, h, 0))
    return !!b && b.boundingBox !== 'empty' && !/water|lava/.test(b.name) && b.name !== 'bedrock' &&
      !!missingHarvestTool(bot, b, mcData) && !handBreaks(bot, b)
  })
  if (hardOver) {
    if (c.aside >= ASIDE_LIMIT) {
      c.stopped = `${blocked}; отошёл на ${c.aside} и всё ещё под твёрдой породой`
      return 'stop'
    }
    const off = await sideStep(bot, mcData, ctl, deadline, feet, true)
    c.dug += off.dug
    if (!off.ok) return undefined
    c.aside++
    c.dir = null
    return 'next'
  }
  return undefined
}

// Открытый горизонтальный выход (из-под навеса/кроны/выемки): BFS по видимым проходимым клеткам
// в пределах 8 блоков — сначала к клетке под открытым небом или выше текущей, иначе к самой дальней
// непосещённой проходимой клетке. Честно: опирается только на видимые блоки/поверхность.
function findHorizontalExit (bot, top, visited: Set<string> = new Set()) {
  const start = bot.entity.position.floored()
  const startKey = `${start.x},${start.y},${start.z}`
  const isEmptyDry = b => !!b && b.boundingBox === 'empty' && !/water|lava|bubble_column/.test(b.name)
  const isSolidDry = b => !!b && b.boundingBox === 'block' && !/water|lava|cactus|magma/.test(b.name)
  let canSeeFn: ((cell: any) => boolean) | null = null
  try {
    const pk: typeof import('../pick') = require('../pick')
    if (typeof pk.blockSeen === 'function') canSeeFn = cell => pk.blockSeen(bot, cell.offset(0, -1, 0), { range: 8.5 })
  } catch {}
  const queue: Array<{ cell: any; first: any; dist: number }> = [{ cell: start, first: null, dist: 0 }]
  const seen = new Set<string>([startKey])
  let furthest: { first: any; dist: number } | null = null
  for (let i = 0; i < queue.length && i < 64; i++) {
    const { cell, first, dist } = queue[i]
    for (const dir of SIDES) {
      for (const dy of [1, 0, -1]) {
        const to = cell.plus(dir).offset(0, dy, 0)
        const key = `${to.x},${to.y},${to.z}`
        if (seen.has(key) || flat(to, start) > 8) continue
        if (!isSolidDry(bot.blockAt(to.offset(0, -1, 0)))) continue
        if (!isEmptyDry(bot.blockAt(to)) || !isEmptyDry(bot.blockAt(to.offset(0, 1, 0)))) continue
        if (dy === 1 && !isEmptyDry(bot.blockAt(cell.offset(0, 2, 0)))) continue
        if (dy === -1 && !isEmptyDry(bot.blockAt(to.offset(0, 2, 0)))) continue
        if (canSeeFn && !first && !canSeeFn(to)) continue
        const next = first || to
        const nextDist = dist + 1
        seen.add(key)
        if (!visited.has(key) && (openSky(bot, to, top) || to.y > start.y)) return next
        if (!visited.has(key) && (!furthest || nextDist > furthest.dist)) furthest = { first: next, dist: nextDist }
        queue.push({ cell: to, first: next, dist: nextDist })
      }
    }
  }
  return furthest ? furthest.first : null
}

// Собрать рукой до `want` мягких блоков рядом (земля/песок/гравий/глина), когда hand=true и рюкзак без блоков.
async function gatherSoftBlocksByHand (bot, mcData, ctl, deadline, want = 4) {
  const feet = bot.entity.position.floored()
  const eye = bot.entity.position.offset(0, 1.62, 0)
  let blockSeenFn: ((bPos: any) => boolean) | null = null
  try {
    const pk: typeof import('../pick') = require('../pick')
    if (typeof pk.blockSeen === 'function') blockSeenFn = p => pk.blockSeen(bot, p, { range: 4.0 })
  } catch {}
  const candidates: Array<{ pos: any; dist: number }> = []
  for (let dx = -3; dx <= 3; dx++) {
    for (let dz = -3; dz <= 3; dz++) {
      for (let dy = -1; dy <= 2; dy++) {
        const pos = feet.offset(dx, dy, dz)
        // Не ломать опору прямо под ногами.
        if (dx === 0 && dz === 0 && dy <= 0) continue
        const b = bot.blockAt(pos)
        if (!b || !SOFT_HAND_BLOCKS.test(b.name)) continue
        const dist = pos.offset(0.5, 0.5, 0.5).distanceTo(eye)
        if (dist > 3.8) continue
        if (wet(bot, pos)) continue
        if (blockSeenFn && !blockSeenFn(pos)) continue
        candidates.push({ pos, dist })
      }
    }
  }
  candidates.sort((a, b) => a.dist - b.dist)
  let dug = 0
  for (const cand of candidates) {
    if (ctl.aborted || gameClock.now() >= deadline || dug >= want) break
    const cut = await breakAt(bot, mcData, ctl, cand.pos, deadline)
    dug += cut.dug
    if (cut.dug > 0) await sleep(150)
    if (dug >= want && pickFiller(bot)) break
  }
  return { dug, gotFiller: !!pickFiller(bot) }
}

// Последний способ — столб на блок.
async function pillarUp (c: Climb, blocked, feet): Promise<Turn> {
  const { ctl, bot, mcData, deadline } = c
  const risk = wet(bot, feet.offset(0, 2, 0)) || wet(bot, feet.offset(0, 3, 0))
  if (risk) { c.stopped = risk; return 'stop' }
  if (!pickFiller(bot)) {
    if (handClimb) {
      if (c.lateralMoves < 6) {
        const exitStep = findHorizontalExit(bot, c.top, c.lateralVisited)
        if (exitStep) {
          c.lateralVisited.add(`${feet.x},${feet.y},${feet.z}`)
          const moved = await stepUpInto(bot, ctl, exitStep)
          if (moved) {
            c.lateralMoves++
            c.aside++
            c.dir = null
            return 'next'
          }
        }
      }
      if (!c.handGathered) {
        c.handGathered = true
        const g = await gatherSoftBlocksByHand(bot, mcData, ctl, deadline, 4)
        c.dug += g.dug
        if (g.gotFiller) return 'next'
      }
    }
    if (!pickFiller(bot)) { c.stopped = `столб строить нечем, а лестницу не вырубить: ${blocked}`; return 'stop' }
  }

  const was = bot.entity.position.y
  const digMcData = handClimb && handColumnOk(bot, mcData, feet) ? null : mcData
  const up = await digUp(bot, ctl, { blocks: 1, mcData: digMcData, tower: true })
  c.dug += up.dug
  if (bot.entity.position.y - was >= 0.9) { c.pillar++; c.wetRun = 0 }
  else { c.stopped = `${up.stopped || 'столб не встал'}; лестница — ${blocked}`; return 'stop' }
  return undefined
}

// Ответ подъёма: где встал, чем и почему, что осталось от кирки, стены и мобы по дороге.
function climbReport (c: Climb) {
  const { session, bot, top, wantY, budgetSeconds, preferPillar, from, startY, before, stairs, pillar, aside, dug, met, wetMoves, plugs, swum } = c
  const here = pitCheck(bot, bot.entity.position.floored(), top)
  const nowY = Math.floor(bot.entity.position.y)
  const out = arrived(c)
  // The full remainder, which the per-leg check above deliberately does not
  const swings = toolBudget(bot, 'pickaxe')
  const toTop = wantY === null ? null : Math.max(0, wantY - nowY)
  const estimate = preferPillar && pillar && !stairs ? 1 : SWINGS_PER_LEVEL
  const pickaxe = Number.isFinite(swings)
    ? {
        left: Math.round(swings),
        leg: Math.ceil(legLevels(gameClock.now() + budgetSeconds * 1000, wantY, nowY) * estimate + (estimate === 1 ? 1 : 0)),
        // Swings are what the tool has; levels are what the brain plans in.
        levels: Math.floor(Math.max(0, swings) / estimate),
        toTop: toTop === null ? undefined : Math.ceil(toTop * estimate)
      }
    : undefined
  if (!out && !c.stopped) c.stopped = 'подъём встал на месте'
  const stopped = c.stopped
  const climbed = Math.round(bot.entity.position.y - startY)
  const mode = stairs && pillar ? 'смешанный' : pillar ? 'столб' : 'лестница'

  const { note, walled } = climbNotes(c, { here, nowY, out, climbed, pickaxe, toTop })

  if (climbed) {
    session.journal.append('подъём',
      `вверх на ${climbed} (${mode}: ступеней ${stairs}, столб ${pillar}) — ${note}`,
      bot.entity.position)
  }

  return {
    from,
    at: xyz(bot.entity.position),
    climbed,
    mode,
    stairs,
    pillar,
    aside,
    dug,
    // Undefined and not an empty array on purpose: «стен не строил» is the
    // normal climb, and a field that is always there stops being read.
    walls: walled.length ? walled : undefined,
    met: met.length ? met : undefined,
    // Same rule as walls: absent on a dry climb. `plugged` are blocks now
    // standing where water ran, `dry` whether the body ended the call out of it.
    water: wetMoves
      ? { moves: wetMoves, plugged: plugs.length ? plugs : undefined, swam: swum || undefined, dry: !inWater(bot) }
      : undefined,
    pickaxe,
    // A default climb also exits through open sky and two sides; report its actual arrival proof.
    out: here.out || wantY === null && out,
    sky: here.sky,
    // «я больше не в яме» and «я на поверхности» are separate decisions: the
    pit: !here.free,
    gained: diffItems(before, countItems(bot)),
    note,
    lowHp: /^здоровья \d/.test(stopped || '') || undefined,
    stopped: stopped || undefined
  }
}

// Записка ответа: итог подъёма и что дальше, мимо кого полез, чем закрылся, хватит ли кирки.
function climbNotes (c: Climb, { here, nowY, out, climbed, pickaxe, toTop }) {
  const { bot, wantY, aside, walls, met, outflanked, standingUseless, worn, stopped } = c
  let note = `поднялся на ${climbed} — позови ещё раз, полезу дальше отсюда`
  // Ahead of every other branch, «пришёл» included. Reproduced offline in a 1x1
  if (stopped && (/из воды сам не выбраться/.test(stopped) || inWater(bot))) {
    const mine = /из воды сам не выбраться/.test(stopped)
    note = `${climbed ? `поднялся на ${climbed}, дальше не полезу` : 'вверх ни на блок'}: ${stopped}. ` +
      (mine
        ? 'Звать подъём ещё раз с этого места бесполезно — сначала сделай названное'
        : `Я всё ещё в воде на ${spot(bot.entity.position.floored())}${eyeWet(bot) ? ', голова под водой' : ''}, и сама она с меня не сойдёт: ${waterNext(bot)}`)
  } else if (out && !climbed) note = here.out ? 'и так наверху, лезть не пришлось' : `и так на y=${nowY}, выше не просили`
  else if (here.out && wantY !== null && nowY < wantY) {
    // Not a failure and not worth another call: the mine is behind us and the
    // rest of the difference is open air over a field.
    note = `вылез наружу на y=${nowY}; до заказанных ${wantY} отсюда только столбом — это уже не подъём из шахты`
  } else if (out && wantY === null) note = 'вылез под открытое небо'
  else if (out) note = `поднялся до y=${nowY}`
  else if (/спиной к нему/.test(stopped || '')) {
    // Ahead of the sidestep line because a mob that turned up after the
    const fix = /нужно \d+ блока/.test(stopped)
      ? 'дай мне блоков на стену (накопай камня или достань из сундука) или убей его (mc_fight) — и зови снова'
      : outflanked
        ? `сделай, как сказано выше, и зови снова — заслон на ${spot(outflanked.cell)} стоит, но вокруг открыто и его обходят, второй такой же его не остановит`
        : standingUseless
          ? `сделай, как сказано выше, и зови снова — блоки я ставлю, ${standingUseless.blocks} встали на ${standingUseless.at.map(spot).join(', ')}, но линию к нему отсюда не режут, и второй заход поставит то же`
          : 'сделай, как сказано выше, и зови снова — сам я тут стену поставить не могу'
    note = `${climbed ? `поднялся на ${climbed}, дальше не полезу: ` : ''}${stopped}. Отсюда подъём будет отвечать то же самое — ${fix}`
  } else if (!climbed && worn) {
    // Deliberately not folded into AGAIN_WONT_HELP: a craft really does make
    note = `вверх ни на блок. ${stopped}`
  } else if (!climbed && /^здоровья \d/.test(stopped || '')) {
    // The same lie as the pickaxe refusal one branch up, and now reachable where
    note = `вверх ни на блок. ${stopped} — сначала поешь (mc_eat) и дай хп вернуться (mc_wait 60); звать подъём раньше бесполезно`
  } else if (!climbed && aside) {
    // «отсюда» is a different square than the one this call started on, so
    note = `вверх не пустило, отошёл от опасного места на ${aside} — позови ещё раз, отсюда полезу`
  } else if (!climbed && AGAIN_WONT_HELP.test(stopped || '')) {
    // The brain calls this in a loop until it gains height, so a stop that the
    // next call would hit identically has to say so out loud.
    note = here.free
      ? `не в яме — вокруг открыто, а вверх отсюда ничего не сделать (${stopped}); звать ещё раз бесполезно`
      : `не поднялся ни на блок (${stopped}); звать ещё раз с этого места бесполезно`
  }

  // What the wall is made of and where it stands, read back out of the world
  const walled = walls.map(w => {
    let standing = w.solid.length > 0
    for (const h of w.solid) {
      if (!standing) break
      const b = bot.blockAt(w.cell.offset(0, h, 0))
      standing = !!b && b.boundingBox === 'block'
    }
    return {
      who: w.who,
      // Which of the two shapes it was. A drift wall closes the corridor and
      kind: w.kind,
      at: xyz(w.cell),
      block: w.block,
      blocks: w.blocks,
      height: w.height,
      from: w.from,
      seconds: w.seconds,
      standing
    }
  })
  const past = met.filter(m => m.what === 'мимо')
  if (past.length) {
    const m = past[past.length - 1]
    const rangedNote = RANGED.has(m.who) ? 'не видит меня напрямую' : 'с дистанции не бьёт'
    note += `; мимо ${m.who} в ${m.dist} бл. полез не останавливаясь: он меня ни разу не тронул, вплотную не подошёл и ${rangedNote} — если это неверно, скажи, и я буду вставать и на таких`
  }
  if (walled.length) {
    const w = walled[walled.length - 1]
    const spent = walled.reduce((n, x) => n + x.blocks, 0)
    note += `; закрылся от ${w.who} (${w.kind} на ${spot(w.at)}, ${w.block || 'чем было'})` +
      (walled.length > 1 ? `, всего ${walled.length} стены на ${spent} бл.` : `, ${w.blocks} бл. за ${w.seconds} с`)
    if (!w.standing) note += '; СТЕНЫ ТАМ УЖЕ НЕТ — он снова на свободе'
    else if (outflanked && spot(outflanked.cell) === spot(w.at)) note += ' — стоит, но он его обошёл'
  }

  // Climbing past a mob on purpose and failing to notice one look identical in
  // an answer that does not mention it, and only one of them is trustworthy.
  if (climbed && !walled.length) {
    const near = nearestHostile(bot, MOB_WATCH)
    if (near && !seenBy(bot, MOB_WATCH)) note += `; рядом ${near.name}, но между нами порода — потому и полез`
  }

  // Said out loud only when the two answers differ: the leg is paid for, the
  // top is not, and the brain has to arrange more pickaxe before it gets there.
  if (pickaxe && pickaxe.toTop && pickaxe.left < pickaxe.toTop && !out) {
    note += `; кирки хватит примерно на ${pickaxe.levels} ${levelWord(pickaxe.levels)} из ${toTop}`
  }
  return { note, walled }
}

const REFUGE_NEUTRAL = /^(enderman|piglin|zombified_piglin)$/

const MOB_SPEED = {
  zombie: 0.23, husk: 0.23, drowned: 0.23, zombie_villager: 0.23, blaze: 0.23,
  skeleton: 0.25, stray: 0.25, bogged: 0.25, parched: 0.25, wither_skeleton: 0.25, creeper: 0.25,
  witch: 0.25, silverfish: 0.25, endermite: 0.25, magma_cube: 0.2,
  spider: 0.3, cave_spider: 0.3, hoglin: 0.3, zoglin: 0.3, ravager: 0.3,
  piglin: 0.35, piglin_brute: 0.35, vindicator: 0.35, pillager: 0.35
}

function chaseBps (name) {
  const s = MOB_SPEED[name] ?? 0.3
  return 20 * 0.98 * s * s / (1 - 0.6 * 0.91)
}

const MOB_REACH = 1.45

const HOLE_DEPTH = 3

const REFUGE_FLEE_MS = 2500

const HOT_CELL = /^(lava|fire|soul_fire)$/

// Живое дробное здоровье (0 < hp < 1) никогда не округляется до 0 (P0-S9).
function aliveHp (hp: number | null | undefined): number {
  const n = Number(hp ?? 0)
  return n > 0 ? Math.max(1, Math.round(n)) : 0
}

function holePlan (bot, mcData, feet) {
  const tryDepth = (depth: number) => {
    // На глубине 2 крыша встаёт в клетку ног (y+0): без твёрдой стенки рядом в y+0 её не к чему прислонить.
    if (depth === 2 && !SIDES.some(s => bot.blockAt(feet.plus(s))?.boundingBox === 'block')) return null
    let ms = 0
    for (let k = 1; k <= depth; k++) {
      const b = bot.blockAt(feet.offset(0, -k, 0))
      if (!b || b.boundingBox !== 'block' || b.name === 'bedrock' || /water|lava/.test(b.name) || FALLS.has(b.name)) return null
      for (const s of SIDES) {
        const side = bot.blockAt(feet.offset(s.x, -k, s.z))
        if (!side || /water|lava|bubble_column/.test(side.name)) return null
        // Клетки тела на дне (ноги и голова) — со всех сторон сплошь: нора у склона/пещеры с открытым боком — вход
        // мобам (trapJ 03.10, lowhp: «нора на 3, потолок закрыт» на склоне — зомби вошёл сбоку, 5 → 0).
        if (k >= depth - 1 && side.boundingBox !== 'block') return null
      }
      if (mcData && missingHarvestTool(bot, b, mcData)) return null
      let t = Infinity
      try { t = (require('.././tools') as typeof import('.././tools')).bestFor(bot, b).ms } catch {}
      if (!Number.isFinite(t) || t > 2500) return null
      ms += t + 450 // и падение в выкопанное (sinkOne ждёт 450 мс)
    }
    const floor = bot.blockAt(feet.offset(0, -depth - 1, 0))
    if (!floor || floor.boundingBox !== 'block' || /water|lava/.test(floor.name)) return null
    return { depth, ms: Math.round(ms) }
  }
  return tryDepth(HOLE_DEPTH) || tryDepth(2)
}

function pocketOf (bot, foes) {
  const sealed: typeof import('../sealed') = require('../sealed')
  let air = null
  try { air = sealed.localAir(bot) } catch { return null }
  if (!air || air.size < 2 || sealed.exposure(bot, new Set(air)).length) return null
  let closedBox: boolean | undefined
  for (const h of foes) {
    // A close zombie can be on the other side of a full block. Its distance
    // only matters for this one-cell shelter if its hitbox reaches inside.
    if (air.size === 2 && h.d <= 3 && /^(zombie|zombie_villager|husk|drowned|phantom|spider|cave_spider)$/.test(h.e.name)) {
      const body = sealed.bodyCells(bot)
      closedBox ??= (require('.././fortify') as typeof import('.././fortify')).refugeNeed(bot, body[0])?.blocks === 0
      if (closedBox && !body.some(p => occupiedByEntity(bot, p, { entities: [h.e] }))) continue
    }
    // Клетка, занятая мобом, для localAir — не воздух (liveCls), и карман «замыкался» у самого зомби: trap0 02.10,
    // лесенка в пещере — «карман без врагов» при зомби в 0.7 бл., смерть. Моб в кармане или у его края — не карман.
    if (h.d <= 3) return null
    const p = h.e.position.floored()
    for (const dy of [0, 1]) if (air.has(`${p.x},${p.y + dy},${p.z}`)) return null
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      for (const dy of [0, 1]) if (air.has(`${p.x + dx},${p.y + dy},${p.z + dz}`)) return null
    }
  }
  return air
}

const PILLAR = 4

const CLIMBERS = /^(spider|cave_spider|drowned)$/

export {
  aliveHp, handClimb, handBreaks, breakAt, stairStep, sideStep, surface, surfaceBody, findHorizontalExit,
  gatherSoftBlocksByHand, SOFT_HAND_BLOCKS, REFUGE_NEUTRAL, MOB_SPEED, chaseBps,
  MOB_REACH, HOLE_DEPTH, REFUGE_FLEE_MS, HOT_CELL, holePlan, pocketOf, PILLAR, CLIMBERS
}

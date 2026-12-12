const { aliveHp, PILLAR, CLIMBERS, REFUGE_NEUTRAL, HOT_CELL, MOB_REACH, REFUGE_FLEE_MS, chaseBps, holePlan, pocketOf } = require('./surface-body')
const { gameClock, worlds, placeBlockAt, digUp, pickFiller, withTimeout, occupiedByEntity, sleep, xyz, travelXZ, inWater, findNearestLand, findSwimRoute, escapeWater, Vec3, exitShelter }: typeof import('./enter-shelter') = require('./enter-shelter')
const DESERT_FALLING = /^(sand|red_sand|gravel)$/
const HOLE_SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]]

// Пустынная нора в песок/песчаник при пустом рюкзаке (W3-5): holePlan отвергает FALLS,
// но на 2–3 вниз в песок с опциональной боковой нишей под твёрдым потолком стрелок (parched/skeleton) теряет линию огня.
function desertHolePlan (bot, mcData, feet) {
  const { missingHarvestTool } = require('.././items') as typeof import('.././items')
  const tools = require('.././tools') as typeof import('.././tools')
  const tryDepth = (depth: number) => {
    let ms = 0, hasSand = false, steadyDig = false
    for (let k = 1; k <= depth; k++) {
      const b = bot.blockAt(feet.offset(0, -k, 0))
      if (!b || b.boundingBox !== 'block' || b.name === 'bedrock' || /water|lava/.test(b.name)) return null
      if (DESERT_FALLING.test(b.name)) hasSand = true
      else steadyDig = true
      for (const [sx, sz] of HOLE_SIDES) {
        const side = bot.blockAt(feet.offset(sx, -k, sz))
        if (!side || /water|lava|bubble_column/.test(side.name)) return null
        if (k >= depth - 1 && side.boundingBox !== 'block') return null
      }
      if (mcData?.blocks && typeof missingHarvestTool === 'function' && missingHarvestTool(bot, b, mcData)) return null
      let t = Infinity
      try { t = tools.bestFor(bot, b).ms } catch {}
      if (!Number.isFinite(t) && DESERT_FALLING.test(b.name)) t = 750
      if (!Number.isFinite(t) || t > 2500) return null
      ms += t + 450
    }
    if (!hasSand) return null
    const floor = bot.blockAt(feet.offset(0, -depth - 1, 0))
    if (!floor || floor.boundingBox !== 'block' || /water|lava/.test(floor.name)) return null
    let alcove: { dx: number; dz: number } | null = null
    for (const [dx, dz] of HOLE_SIDES) {
      const ceil = bot.blockAt(feet.offset(dx, -depth + 2, dz))
      const w0 = bot.blockAt(feet.offset(dx, -depth, dz))
      const w1 = bot.blockAt(feet.offset(dx, -depth + 1, dz))
      if (!ceil || ceil.boundingBox !== 'block' || DESERT_FALLING.test(ceil.name) || /water|lava/.test(ceil.name)) continue
      if (!w0 || !w1 || w0.name === 'bedrock' || w1.name === 'bedrock' || /water|lava/.test(w0.name) || /water|lava/.test(w1.name)) continue
      if (mcData?.blocks && typeof missingHarvestTool === 'function' && (missingHarvestTool(bot, w0, mcData) || missingHarvestTool(bot, w1, mcData))) continue
      alcove = { dx, dz }
      break
    }
    return { depth, ms: Math.round(ms), desert: true, steadyDig, alcove }
  }
  return tryDepth(3) || tryDepth(2)
}

const PILLAR_RANGED = /^(skeleton|stray|bogged|parched|pillager|witch|blaze|ghast|guardian|elder_guardian|shulker|evoker|breeze)$/
const CLOSE_ARCHERS = /^(skeleton|stray|bogged|parched)$/
const TUNNEL_MELEE = /^(piglin|piglin_brute|wither_skeleton|zombie|zombie_villager|husk|drowned|vindicator|hoglin|zoglin|spider|cave_spider)$/
const BLAST_RESISTANT_FILLER = /^(obsidian|crying_obsidian|cobblestone|mossy_cobblestone|cobbled_deepslate|blackstone|polished_blackstone|polished_blackstone_bricks|nether_bricks|red_nether_bricks|cracked_nether_bricks|chiseled_nether_bricks|basalt|polished_basalt|smooth_basalt|stone|deepslate|stone_bricks|mossy_stone_bricks|cracked_stone_bricks|deepslate_bricks|deepslate_tiles|andesite|diorite|granite|tuff|end_stone|end_stone_bricks)$/
const LEDGE_LIQUID = /water|lava|bubble_column/
const LEDGE_BAD = /^(lava|fire|soul_fire|magma_block|campfire|soul_campfire|cactus|sweet_berry_bush|wither_rose|powder_snow|cobweb|pointed_dripstone|scaffolding)$/
const HOT_FLOOR = /^(magma_block|campfire|soul_campfire)$/
const Vec3Ctor: typeof import('vec3').Vec3 = Vec3 || require('vec3')
const LEDGE_SIDES = [new Vec3Ctor(1, 0, 0), new Vec3Ctor(-1, 0, 0), new Vec3Ctor(0, 0, 1), new Vec3Ctor(0, 0, -1)]

// Взрывоустойчивые блоки (blast resistance >= 6.0 — выдерживают огненные шары гаста, в отличие от незерака 0.4) (W14-2a, Slot 1).
// Исключаем неразрушимый обсидиан без алмазной кирки через fortify.canBreakOut, чтобы не запереть себя.
function blastResistantFiller (bot, needed = 1): { item: any; count: number; total: number } | null {
  if (!bot?.inventory?.items) return null
  const fortify: typeof import('.././fortify') = require('.././fortify')
  const items = bot.inventory.items().filter((i: any) => i && i.count > 0 && BLAST_RESISTANT_FILLER.test(i.name || ''))
  if (!items.length) return null
  const byName = new Map<string, { item: any; count: number; obsidian: boolean }>()
  const gBot = bot.entity ? grounded(bot) : bot
  for (const it of items) {
    const breakOk = typeof fortify?.canBreakOut === 'function' ? fortify.canBreakOut(gBot, it) : !/obsidian/.test(it.name)
    if (!breakOk) continue
    const prev = byName.get(it.name)
    if (prev) prev.count += it.count
    else byName.set(it.name, { item: it, count: it.count, obsidian: /obsidian/.test(it.name) })
  }
  const list = [...byName.values()]
  if (!list.length) return null
  const total = list.reduce((s, e) => s + e.count, 0)
  // Предпочитаем не-обсидиан (быстрее ломать) и стек с количеством >= needed, затем самый большой стек.
  list.sort((a, b) =>
    Number(b.count >= needed) - Number(a.count >= needed) ||
    Number(a.obsidian) - Number(b.obsidian) ||
    b.count - a.count
  )
  return { item: list[0].item, count: list[0].count, total }
}

// Находится ли тело в узком 1-широком коридоре/штреке перед приближающимся врагом (W14-2b, Slot 4):
// обе перпендикулярные стенки (у тела или в клетке перед ним) твёрдые — заслон в 1–2 блока полностью запечатывает проход.
function isCorridorAhead (bot, foePos): boolean {
  if (!bot?.entity?.position || !foePos || typeof bot.blockAt !== 'function') return false
  const cell = standCellOf(bot)
  const dx = foePos.x - (cell.x + 0.5)
  const dz = foePos.z - (cell.z + 0.5)
  if (Math.hypot(dx, dz) < 0.3) return false
  const side = Math.abs(dx) >= Math.abs(dz)
    ? new Vec3Ctor(dx >= 0 ? 1 : -1, 0, 0)
    : new Vec3Ctor(0, 0, dz >= 0 ? 1 : -1)
  const perps = side.x !== 0
    ? [new Vec3Ctor(0, 0, 1), new Vec3Ctor(0, 0, -1)]
    : [new Vec3Ctor(1, 0, 0), new Vec3Ctor(-1, 0, 0)]
  const hasWall = (base: any, p: any) =>
    bot.blockAt(base.plus(p))?.boundingBox === 'block' || bot.blockAt(base.plus(p).offset(0, 1, 0))?.boundingBox === 'block'
  const pinchedAt = (base: any) => perps.every(p => hasWall(base, p))
  return pinchedAt(cell) || pinchedAt(cell.plus(side))
}

function hasFireResistance (bot): boolean {
  if (!bot?.entity) return false
  if (bot._ndFrUntil && gameClock.now() < bot._ndFrUntil) return true
  try {
    const kit: typeof import('.././fightkit') = require('.././fightkit')
    return !!(typeof kit?.hasEffect === 'function' && kit.hasEffect(bot, 'fire_resistance'))
  } catch {
    return false
  }
}

// Тело реально горит (metadata[0] & 1) без огнестойкости (W13-3b, Slot 3).
function isOnFire (bot): boolean {
  return !!(bot?.entity?.metadata?.[0] & 1) && !hasFireResistance(bot)
}

// Стоим на обжигающем полу (magma_block / campfire / soul_campfire) без огнестойкости (W13-3b, Slot 3).
function isOnHotFloor (bot, feet = null): boolean {
  if (!bot?.entity?.position || typeof bot.blockAt !== 'function' || hasFireResistance(bot)) return false
  const f = feet || bot.entity.position.floored()
  const below = bot.blockAt(f.offset(0, -1, 0))
  if (below && HOT_FLOOR.test(below.name || '')) return true
  const under = bot.blockAt(bot.entity.position.offset(0, -0.2, 0))
  return !!(under && HOT_FLOOR.test(under.name || ''))
}

function isLedgeFullCube (b) {
  if (!b || b.boundingBox !== 'block' || LEDGE_LIQUID.test(b.name) || LEDGE_BAD.test(b.name)) return false
  const s = b.shapes
  if (!Array.isArray(s) || !s.length) return true
  return s.length === 1 && s[0][0] <= 0 && s[0][1] <= 0 && s[0][2] <= 0 && s[0][3] >= 1 && s[0][4] >= 1 && s[0][5] >= 1
}

// Безопасный твёрдый пол под коробку, включая слегка заниженные блоки вроде dirt_path (15/16 = 0.9375),
// farmland, soul_sand, mud или нижние плиты (W13-3c, Slot 1).
function isLedgeFloor (b) {
  if (isLedgeFullCube(b)) return true
  if (!b || b.boundingBox !== 'block' || LEDGE_LIQUID.test(b.name) || LEDGE_BAD.test(b.name)) return false
  const s = b.shapes
  if (!Array.isArray(s) || !s.length) return true
  const maxY = Math.max(...s.map(box => Number(box[4]) || 0))
  return maxY >= 0.45
}

// Фактическая воздушная клетка ног: на dirt_path (y=62.94) feetCell() указывает внутрь блока dirt_path (y=62),
// тогда как тело стоит в воздушной клетке над ним (y=63) (W13-3c, Slot 1).
function standCellOf (bot, feet = null) {
  const fortify: typeof import('.././fortify') = require('.././fortify')
  const f = feet || (typeof fortify?.feetCell === 'function' ? fortify.feetCell(bot) : bot.entity.position.floored())
  if (!bot?.entity?.position || typeof bot.blockAt !== 'function') return f
  const fb = bot.blockAt(f)
  if (fb && isLedgeFloor(fb) && !isLedgeFullCube(fb) && bot.entity.position.y - f.y >= 0.45) {
    return f.offset(0, 1, 0)
  }
  return f
}

function isLedgeOpenCell (b) {
  return !!b && b.boundingBox === 'empty' && !LEDGE_LIQUID.test(b.name) && !LEDGE_BAD.test(b.name)
}

function wallHasSupport (bot, c, s) {
  const w = c.plus(s)
  if (isLedgeFloor(bot.blockAt(w.offset(0, -1, 0)))) return true
  if (isLedgeFullCube(bot.blockAt(w.plus(s)))) return true
  const perp = s.x !== 0 ? [new Vec3Ctor(0, 0, 1), new Vec3Ctor(0, 0, -1)] : [new Vec3Ctor(1, 0, 0), new Vec3Ctor(-1, 0, 0)]
  return perp.some(p => isLedgeFullCube(bot.blockAt(w.plus(p))))
}

// Коробка на вершине столба 1×1, узком уступе над обрывом (W11 Slot 2) или неполном полу (dirt_path/soul_sand, W13-3c Slot 1):
// когда fortify.refugeNeed → null, можно честно расширить опору на 1..4 блока (или закрыться прямо на dirt_path).
function ledgeBoxPlan (bot, c, have) {
  if (!bot || !c || typeof bot.blockAt !== 'function') return null
  const floor = bot.blockAt(c.offset(0, -1, 0))
  if (!isLedgeFloor(floor)) return null
  if (!isLedgeOpenCell(bot.blockAt(c)) || !isLedgeOpenCell(bot.blockAt(c.offset(0, 1, 0)))) return null
  const top = bot.blockAt(c.offset(0, 2, 0))
  if (!top) return null
  const roofSolid = isLedgeFullCube(top)
  if (!roofSolid && !isLedgeOpenCell(top)) return null
  if (!pickFiller(bot, { steady: true })) return null
  let walls = 0
  let wallBlocks = 0
  const footings: any[] = []
  for (const s of LEDGE_SIDES) {
    const w0 = bot.blockAt(c.plus(s))
    const w1 = bot.blockAt(c.plus(s).offset(0, 1, 0))
    let whole = true
    if (!isLedgeFullCube(w0)) {
      if (!isLedgeOpenCell(w0)) return null
      whole = false
      wallBlocks++
      if (!wallHasSupport(bot, c, s)) {
        const foot = bot.blockAt(c.plus(s).offset(0, -1, 0))
        if (!isLedgeOpenCell(foot)) return null
        footings.push(s)
      }
    }
    if (!isLedgeFullCube(w1)) {
      if (!isLedgeOpenCell(w1)) return null
      whole = false
      wallBlocks++
    }
    if (whole) walls++
  }
  const partialFloor = !isLedgeFullCube(floor)
  if (!footings.length && !partialFloor) return null
  const leans = !roofSolid && (LEDGE_SIDES.some(s => isLedgeFullCube(bot.blockAt(c.plus(s).offset(0, 2, 0)))) ||
    isLedgeFullCube(bot.blockAt(c.offset(0, 3, 0))))
  const roofBlocks = roofSolid ? 0 : leans ? 1 : 2
  const blocks = footings.length + wallBlocks + roofBlocks
  if (blocks > have) return null
  return { cell: c, dist: 0, walls, wallBlocks, roofSolid, leans, blocks, footings, ledge: true, partialFloor }
}

// Сойти с magma_block / campfire на ближайшую безопасную твёрдую клетку в 1..2 блоках (W13-3b, Slot 3).
async function stepOffHotFloor (bot, ctl, maxMs = 1200): Promise<boolean> {
  if (!bot?.entity?.position || typeof bot.blockAt !== 'function' || ctl?.aborted) return false
  if (!isOnHotFloor(bot)) return true
  const me = bot.entity.position.floored()
  let best: { cell: any; d: number } | null = null
  for (let dx = -2; dx <= 2; dx++) {
    for (let dz = -2; dz <= 2; dz++) {
      if (!dx && !dz) continue
      for (const dy of [0, 1, -1]) {
        const c = me.offset(dx, dy, dz)
        const floor = bot.blockAt(c.offset(0, -1, 0))
        const f = bot.blockAt(c)
        const h = bot.blockAt(c.offset(0, 1, 0))
        if (!floor || floor.boundingBox !== 'block' || HOT_FLOOR.test(floor.name || '') || HOT_CELL.test(floor.name || '') || LEDGE_LIQUID.test(floor.name || '')) continue
        if (!isLedgeOpenCell(f) || !isLedgeOpenCell(h)) continue
        const d = Math.hypot(dx, dz) + Math.abs(dy) * 0.4
        if (!best || d < best.d) best = { cell: c, d }
      }
    }
  }
  if (!best) return false
  await stepTo(bot, ctl, best.cell, maxMs)
  return !isOnHotFloor(bot)
}

// Ближайшая видимая неглубокая вода в 6 блоках для тушения огня без ведра воды (честный луч зрения, W13-3b).
function findNearbyWater (bot, radius = 6) {
  if (!bot?.entity?.position || typeof bot.blockAt !== 'function') return null
  const me = bot.entity.position.floored()
  const eye = bot.entity.position.offset(0, 1.62, 0)
  const { raySees }: Partial<typeof import('.././perception')> = (() => { try { return require('.././perception') } catch { return {} } })()
  let best: { cell: any; d: number } | null = null
  for (let dx = -radius; dx <= radius; dx++) {
    for (let dz = -radius; dz <= radius; dz++) {
      if (!dx && !dz) continue
      const hd = Math.hypot(dx, dz)
      if (hd > radius) continue
      for (const dy of [0, -1, 1]) {
        const c = me.offset(dx, dy, dz)
        const b = bot.blockAt(c)
        if (!b || b.name !== 'water') continue
        const above = bot.blockAt(c.offset(0, 1, 0))
        if (!above || above.boundingBox !== 'empty' || LEDGE_LIQUID.test(above.name || '')) continue
        const floor = bot.blockAt(c.offset(0, -1, 0))
        if (!floor || floor.boundingBox !== 'block' || HOT_FLOOR.test(floor.name || '')) continue
        if (typeof raySees === 'function' && !raySees(bot, eye, c.offset(0.5, 0.9, 0.5))) continue
        const d = hd + Math.abs(dy) * 0.5
        if (!best || d < best.d) best = { cell: c, d }
      }
    }
  }
  return best ? best.cell : null
}

// Можно ли дойти по прямой (как stepTo) от from к cell без провала в овраг >2 бл. или стены в 2 бл. (W11 Slot 2).
function ledgePathClear (bot, from, to) {
  if (!from || !to || typeof bot.blockAt !== 'function') return true
  const dist = Math.hypot(to.x - from.x, to.z - from.z)
  const steps = Math.max(1, Math.ceil(dist))
  let y = from.y
  for (let i = 1; i <= steps; i++) {
    const t = i / steps
    const x = Math.round(from.x + (to.x - from.x) * t)
    const z = Math.round(from.z + (to.z - from.z) * t)
    let stepped = false
    for (const dy of [0, 1, -1, -2]) {
      const yy = y + dy
      if (dy === 1) {
        const prevX = Math.round(from.x + (to.x - from.x) * ((i - 1) / steps))
        const prevZ = Math.round(from.z + (to.z - from.z) * ((i - 1) / steps))
        const over = bot.blockAt(new Vec3Ctor(prevX, y + 2, prevZ))
        if (!isLedgeOpenCell(over)) continue
      }
      const floor = bot.blockAt(new Vec3Ctor(x, yy - 1, z))
      const feet = bot.blockAt(new Vec3Ctor(x, yy, z))
      const head = bot.blockAt(new Vec3Ctor(x, yy + 1, z))
      if (floor && floor.boundingBox === 'block' && !LEDGE_LIQUID.test(floor.name) && !LEDGE_BAD.test(floor.name) &&
        isLedgeOpenCell(feet) && isLedgeOpenCell(head)) {
        y = yy
        stepped = true
        break
      }
    }
    if (!stepped) return false
  }
  return Math.abs(y - to.y) <= 1
}

const CLOSE_HOGLIN = /^(hoglin|zoglin)$/

function closeHoglinPillar (bot, blocks, { onFire = false, hotFloor = false }: any = {}) {
  if (blocks < 3 || onFire || hotFloor || isOnFire(bot)) return null
  const fortify: typeof import('.././fortify') = require('.././fortify')
  const feet = typeof fortify.feetCell === 'function' ? fortify.feetCell(bot) : bot.entity.position.floored()
  if (isOnHotFloor(bot, feet)) return null
  // >= 3 air blocks above head (y+2, y+3, y+4) allows a 3-block pillar out of Hoglin reach.
  for (let k = 2; k <= 4; k++) {
    const b = bot.blockAt(feet.offset(0, k, 0))
    if (!b || b.boundingBox !== 'empty' || /water|lava/.test(b.name)) return null
  }
  return { height: 3, lift: 0, ms: 300 + 3 * 450, hoglin: true }
}

function pillarPlan (bot, blocks, foes, shooters, { onFire = false, hotFloor = false }: any = {}) {
  // Никогда не строить столб вверх, пока тело горит (on_fire) или стоит на magma_block/campfire (W13-3b, Slot 3).
  if (blocks < PILLAR || shooters.length || onFire || hotFloor || isOnFire(bot)) return null
  if (foes.some(h => CLIMBERS.test(h.e.name) || h.e.name === 'creeper' || (h.doc.radius === 0 && h.doc.range) ||
    (h.doc.range && PILLAR_RANGED.test(h.e.name) && h.d <= h.doc.range))) return null
  const feet = (require('.././fortify') as typeof import('.././fortify')).feetCell(bot)
  if (isOnHotFloor(bot, feet)) return null
  const lift = standTop(bot, feet)
  if (blocks < PILLAR + lift) return null
  // Над головой свободно на весь подъём и прыжок с верха.
  for (let k = 2; k <= PILLAR + lift + 2; k++) {
    const b = bot.blockAt(feet.offset(0, k, 0))
    if (!b || b.boundingBox !== 'empty' || /water|lava/.test(b.name)) return null
  }
  return { height: PILLAR + lift, lift, ms: 300 + (PILLAR + lift) * 600 }
}

function standTop (bot, feet) {
  const h = []
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      if (!dx && !dz) continue
      let k = 0
      while (k < 3) {
        const b = bot.blockAt(feet.offset(dx, k, dz))
        if (!b || b.boundingBox !== 'block') break
        k++
      }
      h.push(k)
    }
  }
  const one = h.some(k => k === 1)
  if (h.some(k => k >= 2) && one) return 2
  return one ? 1 : 0
}

function grounded (bot) {
  const g = Object.create(bot)
  g.entity = Object.create(bot.entity)
  g.entity.onGround = true
  g.entity.isInWater = false
  return g
}

// Neutral species can still be the pursuer: use the observed anger flag or
// the existing damage-event attacker memory, never missing gold as proof.
function refugeFoe (bot, e, session = bot._ndGuard?.session) {
  if (!e || e.isValid === false) return false
  if (!REFUGE_NEUTRAL.test(e.name)) return true
  if ((require('../combat') as typeof import('../combat')).liveAttacker(session)?.id === e.id) return true
  if ((require('../ne-guard') as typeof import('../ne-guard')).aggressive(bot, e)) return true
  if (e.name === 'enderman') {
    const i = bot.registry?.entitiesByName.enderman?.metadataKeys?.indexOf('creepy') ?? -1
    return i >= 0 && !!e.metadata?.[i]
  }
  return false
}

function refugeThreats (bot, session, radius = 16) {
  const flee: typeof import('.././flee') = require('.././flee')
  if (typeof flee?.hostilesAround !== 'function') return []
  // Гаст стреляет с 64 блоков: дальнего стрелка учитываем только в его дальности и на виду.
  return flee.hostilesAround(bot, Math.max(radius, flee.DOCTRINE?.ghast?.range ?? 64))
    .filter(h => refugeFoe(bot, h.e, session) && (h.d <= radius ||
      (h.doc.range && h.d <= h.doc.range && (require('.././assess') as typeof import('.././assess')).inSight(bot, h.e))))
}

function refugeLook (session, { radius = 16, stayIn = false }: any = {}) {
  const bot = session.bot
  const t0 = gameClock.now()
  const fortify: typeof import('.././fortify') = require('.././fortify')
  const assess: typeof import('.././assess') = require('.././assess')
  const dim = worlds.worldOf(bot)
  const nether = dim === 'the_nether'
  const feet = fortify.feetCell(bot)
  const stand = standCellOf(bot, feet)
  const me = bot.entity.position
  const foes = refugeThreats(bot, session, radius)
  // Ходячий — угроза, если он на нашем уровне (±4): со скалы в 10 блоках не спустится за стройку.
  const walkers = foes.filter(h => h.d <= radius && h.doc.radius > 0 && Math.abs(h.e.position.y - me.y) <= 4)
  const shooters = foes.filter(h => h.doc.range && h.d <= h.doc.range && assess.inSight(bot, h.e))
  const near = walkers[0] || null
  const creeper = foes.find(h => h.e.name === 'creeper' && (h.d <= 9 || h.swelling))
  const blocks = (require('.././pack') as typeof import('.././pack')).buildCount(bot, dim)
  let lava = !!bot.entity.isInLava
  for (const dy of [0, 1]) {
    const b = bot.blockAt(me.offset(0, dy, 0))
    if (b && HOT_CELL.test(b.name)) lava = true
  }
  const onFire = isOnFire(bot)
  const hotFloor = isOnHotFloor(bot, feet)
  const ghastThreat = nether && (foes.some(h => h.e.name === 'ghast') || shooters.some(h => h.e.name === 'ghast'))
  const from = near ? near.e.position : shooters[0] ? shooters[0].e.position : null
  const hereNeed = typeof fortify.refugeNeed === 'function' ? fortify.refugeNeed(bot, stand) : null
  const localBox: any = hereNeed && hereNeed.blocks <= blocks
    ? { cell: stand, dist: 0, cost: 0, ...hereNeed }
    : ledgeBoxPlan(bot, stand, blocks)
  let sealDoor = false
  if (stayIn && dim.replace(/^minecraft:/, '') === 'overworld' && !lava && !hotFloor && !creeper && hereNeed?.roofSolid && hereNeed.walls === 3 && hereNeed.blocks <= blocks) {
    // The only horizontal way out is also the attacker's line into this cell.
    // Close the doorway from cover while its two cells are still vacant.
    const pick: typeof import('../pick') = require('../pick')
    const build: typeof import('../build') = require('../build')
    const seesFoe = foes.some(h => pick.aim(bot, h.e, { range: radius })?.point)
    if (seesFoe && !build.occupiedByEntity(bot, stand, { visibleOnly: true })) {
      sealDoor = fortify.refugePlan(bot, stand).every(p => !build.occupiedByEntity(bot, p.pos, { visibleOnly: true }))
    }
  }
  // При stayIn=true и запасе блоков >= 16 без ближнего врага в досягаемости строим коробку НА МЕСТЕ,
  // а не идём 2-4 бл. к «выгодной» клетке у стены через магму/уступ (W13-3c, Slot 1).
  let cell: any = (sealDoor || stayIn && blocks >= 16 && !lava && !hotFloor && !creeper && (!near || near.d > 3.5) && localBox)
    ? localBox
    : fortify.refugeCell(bot, from, { have: blocks, foes: foes.map(h => h.e) })
  if (!cell || (cell.dist > 1.2 && !ledgePathClear(bot, stand, cell.cell))) {
    if (localBox) cell = localBox
  }
  // В Аду (особенно под гастом, W14-2a Slot 1) строго предпочитаем взрывоустойчивые блоки (>= 6.0) вместо хрупкого незерака (0.4).
  const blastPick = nether ? blastResistantFiller(bot, cell?.blocks ?? 10) : null
  const filler = (blastPick && (ghastThreat || blastPick.count >= (cell?.blocks ?? 10)) ? blastPick.item : null) ||
    fortify.refugeFiller(grounded(bot), cell?.blocks ?? 10)
  const a: any = {
    dim,
    nether,
    stayIn: !!stayIn,
    sealDoor,
    water: inWater(bot),
    lava,
    onFire,
    hotFloor,
    ghastThreat,
    foes: foes.length,
    walkers: walkers.length,
    shooters: shooters.length,
    nearest: near ? {
      name: near.e.name,
      d: Math.round(near.d * 10) / 10,
      etaMs: Math.round(Math.max(0, Math.hypot(near.e.position.x - me.x, near.e.position.z - me.z) - MOB_REACH) / chaseBps(near.e.name) * 1000)
    } : null,
    creeper: creeper ? { d: Math.round(creeper.d * 10) / 10, swelling: !!creeper.swelling } : null,
    // Ходячий в 16 бл. придёт — укрытие ставить сейчас, пока он идёт (нора его
    // не остановит: выход из норы под ним — самое уязвимое место отхода).
    foeClose: !!near || shooters.length > 0,
    blocks,
    blastFiller: blastPick ? blastPick.item.name : null,
    blastBlocks: blastPick ? blastPick.total : 0,
    filler: filler ? filler.name : null,
    pickaxe: !!fortify.pickaxeOf(bot),
    // Как будто стоим на полу: оценка бывает в прыжке после рывка, а копка в
    // воздухе впятеро дольше (digTime notOnGround) — «не выломаться» было ложным.
    canBreakOut: filler ? fortify.canBreakOut(grounded(bot), filler) : false,
    // ND_NE_REFUGE_HOLE=1 (поток ne 21.10, выкл.): в Аду нора — тоже укрытие (незерак копается за 0.15 с каменной киркой);
    // под огнём гаста на твёрдом хребте нора в 2–3 бл. вниз спасает, когда коробку из незерака сносит взрывом (W14-2a, Slot 1).
    // В верхнем мире при падающем песке (пустыня) — desertHolePlan как запасной вариант для пустого рюкзака (W3-5).
    hole: nether && !neHole() && !ghastThreat ? null : (holePlan(grounded(bot), session.mcData, feet) || (nether ? null : desertHolePlan(grounded(bot), session.mcData, feet))),
    pillar: pillarPlan(bot, blocks, foes, shooters, { onFire, hotFloor }),
    pocket: 0,
    cell: cell || null
  }
  if (cell?.ledge && near && !shooters.length) {
    const away = me.minus(near.e.position)
    a.ledgeRetreat = LEDGE_SIDES.some(d => d.dot(away) > 0 &&
      ledgePathClear(bot, stand, stand.plus(d.scaled(3))))
    // W130/s7: в открытом снизу колодце путь от зомби — вверх по своему стволу.
    // pillarPlan уже проверил высоту, блоки, стрелков, пауков и криперов.
    if (stayIn && dim.replace(/^minecraft:/, '') === 'overworld' && a.pillar && !a.water && !a.lava &&
        !a.ledgeRetreat && cell.walls >= 3 && walkers.every(h => h.e.position.y < stand.y)) a.pillar.upShaft = true
  }
  const pocket = pocketOf(bot, foes)
  a.pocket = pocket ? pocket.size : 0
  // Ниша в стене (ND_REFUGE_NICHE=1): вкопаться на клетку и заложить проём — fortify.nichePlan.
  a.niche = null
  if (nicheOn()) {
    try {
      const np = fortify.nichePlan(grounded(bot), feet, { away: from })
      if (np) a.niche = { side: np.side, cell: np.cell, digMs: np.digMs, ms: np.digMs + 300 + 2 * 180 + 300 }
    } catch {}
  }
  if (process.env.ND_OW_DEATH_RANGED === '1' && dim.replace(/^minecraft:/, '') === 'overworld' && !session.tempo &&
      !(Object.values(bot.entities || {}) as any[]).some(e => e !== bot.entity && e?.username && (require('../pick') as typeof import('../pick')).aim(bot, e, { range: 16 })?.point)) {
    const shieldActive = bot.inventory.slots[45]?.name === 'shield' && gameClock.now() >= (bot._ndShieldDisabledUntil || 0)
    const gear = assess.gearOf([5, 6, 7, 8].map(i => bot.inventory.slots[i]))
    const bows = shieldActive ? [] : shooters.filter(h => /^(skeleton|stray|bogged|parched)$/.test(h.e.name) && assess.sizeUp(bot, h.e, gear)?.ranged)
    // Ведьма пробивает и броню, и щит (indirect_magic): оцениваем её урон без редукции брони даже со щитом (W11).
    const witches = shooters.filter(h => h.e.name === 'witch' && h.d <= 12)
    const shots = [
      ...bows.map(h => ({ hit: assess.afterArmor(assess.MOBS[h.e.name].dmg, gear.armor, gear.tough), everyMs: assess.MOBS[h.e.name].every * 1000 })),
      ...witches.map(() => ({ hit: assess.MOBS.witch.dmg, everyMs: assess.MOBS.witch.every * 1000 }))
    ]
    if (shots.length) a.owRanged = { health: bot.health ?? 0,
      shots,
      meleeEtaMs: Math.min(...walkers.filter(h => !bows.includes(h) && !witches.includes(h)).map(h =>
        Math.max(0, Math.hypot(h.e.position.x - me.x, h.e.position.z - me.z) - MOB_REACH) / chaseBps(h.e.name) * 1000)) }
  }
  // Ближний лучник в прямой пещере/коридоре (≤ 5.5 бл., без быстрого угла и без ближнего рукопашного врага) (W12-3b, Slot 4).
  const closeArcher = shooters.find(h => CLOSE_ARCHERS.test(h.e.name) && h.d <= 5.5 && Math.abs(h.e.position.y - me.y) <= 2.5)
  const closerMelee = walkers.some(h => !CLOSE_ARCHERS.test(h.e.name) && h.d <= 6)
  if (closeArcher && !closerMelee && !creeper && !hasQuickLosCorner(bot, closeArcher.e.position, 3)) {
    a.closeArcherNoCorner = true
  }
  // W16-1b (Slot 2): ближний hoglin/zoglin (<= 5.5 бл., нет дальней атаки, ширина 1.4) — предпочтение 3-блочному столбу
  // (или 2-блочному заслону при низком потолке) вместо breakAway-бегства в CORNERED.
  const closeHoglin = walkers.find(h => CLOSE_HOGLIN.test(h.e.name) && h.d <= 5.5)
  if (closeHoglin && !creeper && !onFire && !hotFloor) {
    a.closeHoglin = { name: closeHoglin.e.name, d: Math.round(closeHoglin.d * 10) / 10, id: closeHoglin.e.id }
    const closeShooter = shooters.some(s => s.d <= 12)
    if (!closeShooter && !ghastThreat) {
      const hp = closeHoglinPillar(bot, blocks, { onFire, hotFloor })
      if (hp) {
        a.hoglinPillar = hp
        if (!a.pillar) a.pillar = hp
      }
    }
  }
  a.ms = gameClock.now() - t0
  return a
}

const nicheOn = () => process.env.ND_REFUGE_NICHE !== '0'
const neHole = () => process.env.ND_NE_REFUGE_HOLE === '1'

function chooseRefuge (a) {
  if (a.lava) return { how: 'flee', code: 'LAVA', why: 'в лаве или огне — не место для укрытия' }
  if (a.water) return { how: 'flee', code: 'IN_WATER', why: 'в воде не закрыться' }
  if (a.hotFloor) return { how: 'flee', code: 'HOT_FLOOR', why: 'стою на магме — сперва сойти на безопасный пол' }
  // Крипер. Закрытая коробка от него держит: SwellGoal.tick гасит фитиль без прямой видимости, а взрыв за целой стеной
  if (a.creeper && (process.env.ND_CREEPER_DODGE === '0' || a.creeper.swelling || a.creeper.d <= 4)) {
    return { how: 'flee', why: `крипер в ${a.creeper.d} бл.${a.creeper.swelling ? ' шипит' : ''} — коробка его не держит, стоять в ней значит не убежать` }
  }
  if (a.pocket) return { how: 'pocket', why: 'вокруг замкнутый карман без врагов — строить нечего' }
  // Горим без врагов (после выхода из лавы/магмы без воды, W13-3b Slot 3): не строить столб/коробку впустую, лечиться на твёрдой земле.
  if (a.onFire && !a.foes && !a.stayIn) return { how: 'flee', why: 'горю без врагов — лечусь на твёрдой земле без столба' }
  const box = !!a.cell && a.canBreakOut
  const pillar = !!a.pillar && !a.onFire && !a.hotFloor
  const canBuildShelter = box || pillar || (!!a.niche && a.blocks >= 2)
  // Под стрелком при наличии блоков лучше коробка/ниша; но с пустым рюкзаком (блоков на укрытие нет вовсе —
  // baseline-p1 слот 2: скелет ночью на спавне → NO_BLOCKS и смерть) нора в мягкий грунт с закрытием
  // выкопанными блоками — единственный шанс выжить (P0-S9).
  // Ад (ND_NE_REFUGE_HOLE или обстрел гаста на твёрдом хребте, W14-2a): нора быстрая и защищает от взрывов, если нет взрывоустойчивых блоков на коробку.
  const netherHoleOk = a.nether && (neHole() || !!a.ghastThreat)
  const hole = !!a.hole && (!a.nether || netherHoleOk) && (!a.hole.desert || !canBuildShelter) &&
    (!a.shooters || (netherHoleOk && (a.ghastThreat || a.hole.ms <= 1500)) || (!a.nether && !canBuildShelter && a.hole.ms <= 4500))
  const boxWhy = () => `коробка: ${a.cell.walls ? `стен готовых ${a.cell.walls}, ` : ''}${a.cell.blocks} бл. из ${a.blocks}` +
    (a.cell.dist ? `, клетка в ${a.cell.dist} бл.` : '')
  if (a.sealDoor && box) return { how: 'box', why: `закрываю единственный проём перед врагом: ${boxWhy()}` }
  const pillarWhy = `столб в ${a.pillar ? a.pillar.height : PILLAR}: ходячие рукой не достанут (блоков ${a.blocks})`
  // Под обстрелом гаста в Аду: при наличии взрывоустойчивых блоков (>= 6.0) на коробку — взрывостойкая коробка;
  // иначе на твёрдом хребте сразу в нору на 2–3 вниз, а не строить хрупкий незерак (W14-2a, Slot 1).
  const blastBoxReady = box && !!a.blastFiller && (a.blastBlocks ?? 0) >= (a.cell?.blocks ?? 10)
  if (a.nether && a.ghastThreat && blastBoxReady) return { how: 'box', why: boxWhy() }
  if (a.nether && a.ghastThreat && hole && !blastBoxReady) {
    return { how: 'hole', why: `гаст: нора вниз на ${a.hole.depth} (~${(a.hole.ms / 1000).toFixed(1)} с) вместо хрупкой коробки из ${a.filler || 'незерака'}` }
  }
  // W16-1b (Slot 2): ближний hoglin/zoglin (<= 5.5 бл., нет дальней атаки) — немедленно 3-блочный столб вместо бегства в CORNERED.
  if (a.closeHoglin && !a.ghastThreat && !a.onFire && !a.hotFloor && (a.hoglinPillar || pillar)) {
    const ph = (a.hoglinPillar || a.pillar).height
    return { how: 'pillar', why: `ближний ${a.closeHoglin.name} (${a.closeHoglin.d} бл.): столб ${ph} бл. вместо бегства` }
  }
  // При stayIn=true и запасе блоков >= 16 без ближнего врага в досягаемости — строим коробку на месте (W13-3c, Slot 1).
  if (a.stayIn && box && (a.blocks ?? 0) >= 16 && (!a.nearest || a.nearest.d > 3.5)) return { how: 'box', why: boxWhy() }
  // Ниша быстрее коробки (пещера, склон) или коробки нет — в нишу.
  const boxMs = box ? (require('.././fortify') as typeof import('.././fortify')).refugeBuildMs(a.cell) + (a.cell.dist || 0) / 4.3 * 1000 : Infinity
  const nicheWhy = () => `ниша в стене: копать ~${(a.niche.digMs / 1000).toFixed(1)} с, заложить 2 бл.`
  // Ад: враг вплотную, нора копается быстрее коробки — нора (рука брута/пиглина ниже его ног не опускается).
  if (a.foeClose && hole && a.nether && a.hole.ms * 2 / 3 < Math.min(boxMs, a.niche ? a.niche.ms : Infinity)) return { how: 'hole', why: `нора вниз на ${a.hole.depth} (~${(a.hole.ms / 1000).toFixed(1)} с) быстрее коробки` }
  if (a.foeClose && a.niche && a.niche.ms < boxMs && (a.blocks >= 2)) return { how: 'niche', why: nicheWhy() }
  if (a.foeClose && box) return { how: 'box', why: boxWhy() }
  if (a.foeClose && pillar) return { how: 'pillar', why: pillarWhy }
  if (hole) return { how: 'hole', why: `нора вниз на ${a.hole.depth} (~${(a.hole.ms / 1000).toFixed(1)} с)` }
  if (box) return { how: 'box', why: boxWhy() }
  if (pillar) return { how: 'pillar', why: pillarWhy }
  if (a.cell && !a.canBreakOut) return { how: 'flee', code: 'NO_BLOCKS', why: `из коробки из ${a.filler} не выломаться — нет кирки` }
  return {
    how: 'flee',
    code: 'NO_BLOCKS',
    why: a.nether
      ? `в Аду вниз не копаю, а на коробку блоков нет (${a.blocks})`
      : a.hole && a.shooters
        ? `на коробку блоков нет (${a.blocks}), а нору под стрелком не копаю`
        : `на коробку блоков нет (${a.blocks}), пол не копается`
  }
}

function buildMsOf (a, how) {
  if (how === 'niche' && a.niche) return a.niche.ms
  if (how === 'box' && a.cell) return (require('.././fortify') as typeof import('.././fortify')).refugeBuildMs(a.cell) + a.cell.dist / 4.3 * 1000
  if (how === 'hole' && a.hole) return a.hole.ms * 2 / 3 // на 2 вниз рука моба уже не достаёт
  if (how === 'pillar' && a.pillar) return 300 + PILLAR * 600
  return 0
}

// Есть ли в 1–3 блоках проходимый угол, разрывающий прямую видимость со стрелком (W12-3b, Slot 4).
function hasQuickLosCorner (bot, shooterPos, maxSteps = 3): boolean {
  if (!bot?.entity?.position || !shooterPos || typeof bot.blockAt !== 'function') return false
  const fleeMod: typeof import('.././flee') = require('.././flee')
  const { raySees }: typeof import('.././perception') = require('.././perception')
  if (typeof fleeMod?.runLength !== 'function' || typeof raySees !== 'function') return false
  const his = shooterPos.offset(0, 1.62, 0)
  for (let k = 0; k < 12; k++) {
    const yaw = (k / 12) * Math.PI * 2
    const dir = { x: -Math.sin(yaw), z: -Math.cos(yaw) }
    const run = fleeMod.runLength(bot, dir, maxSteps, 2)
    if (!run?.path?.length) continue
    for (const st of run.path) {
      if (!raySees(bot, st.pos.offset(0, 1.62, 0), his)) return true
    }
  }
  return false
}

function outrun (a, how) {
  if (how !== 'box' && how !== 'hole' && how !== 'pillar' && how !== 'niche') return false
  if (how === 'box' && a.sealDoor) return false
  // На вершине столба отступать некуда. Уступ у пещерного пола может иметь свободный выход от преследователя.
  if (a.cell?.ledge && !a.ledgeRetreat && how === 'box' && (!a.nearest || a.nearest.d > 2.2)) return false
  // Ближний лучник (≤ 5.5 бл.) в прямой пещере/коридоре без быстрого угла: поворот спиной и бег 2.5–5 с = расстрел (W12-3b, Slot 4).
  if (a.closeArcherNoCorner && (how === 'box' || how === 'niche')) return false
  // W16-1b (Slot 2): от ближнего хоглина не бежать в CORNERED — сразу прыгать на 3-блочный столб на месте.
  if (a.closeHoglin && how === 'pillar') return false
  const buildMs = buildMsOf(a, how)
  if (a.owRanged && (how === 'box' || how === 'niche')) {
    // A bow fires before its owner walks up. Compare the exposed intervals, rather than treating its ETA as melee.
    // Native attack-phase state is unknown; the existing assess interval prices the next shot conservatively.
    const cost = (ms: number) => a.owRanged.shots.reduce((hp: number, shot: { hit: number; everyMs: number }) =>
      hp + shot.hit * Math.ceil(ms / shot.everyMs), 0)
    return !(cost(buildMs) < a.owRanged.health && cost(buildMs) <= cost(REFUGE_FLEE_MS) && a.owRanged.meleeEtaMs >= buildMs)
  }
  return !!a.nearest && a.nearest.etaMs < buildMs
}

function lookLine (a) {
  const bits = [a.dim === 'the_nether' ? 'Ад' : a.dim === 'the_end' ? 'Энд' : 'верхний мир']
  bits.push(a.foes ? `врагов ${a.foes}${a.nearest ? `, ближний ${a.nearest.name} в ${a.nearest.d} бл. (дойдёт за ${(a.nearest.etaMs / 1000).toFixed(1)} с)` : ''}` : 'врагов нет')
  if (a.creeper) bits.push(`крипер в ${a.creeper.d} бл.`)
  bits.push(`блоков ${a.blocks}${a.filler ? ` (${a.filler}${a.canBreakOut ? '' : ', не выломаться'})` : ''}`)
  if (a.cell) bits.push(`клетка ${a.cell.cell.x},${a.cell.cell.y},${a.cell.cell.z} (${a.cell.blocks} бл., стен ${a.cell.walls})`)
  if (a.hole) bits.push(`нора ~${(a.hole.ms / 1000).toFixed(1)} с`)
  if (a.pocket) bits.push(`карман ${a.pocket} кл.`)
  if (a.niche) bits.push(`ниша ~${(a.niche.ms / 1000).toFixed(1)} с`)
  if (a.water) bits.push('в воде')
  if (a.lava) bits.push('в огне')
  if (a.hotFloor) bits.push('на магме')
  if (a.onFire) bits.push('горит')
  return bits.join('; ')
}

const REFUGE_FOOD_BAD = /^(rotten_flesh|spider_eye|poisonous_potato|pufferfish|chicken|suspicious_stew)$/

function hasFood (session) {
  const bot = session.bot
  const foods = (session.mcData && session.mcData.foodsByName) || (bot.registry && bot.registry.foodsByName) || {}
  const meal = (require('.././actions') as typeof import('.././actions')).bestFood(bot, { foodsByName: foods })
  return !!meal && !REFUGE_FOOD_BAD.test(meal.name)
}

async function healStep (session, ctl, minHp) {
  const bot = session.bot
  const kit: typeof import('.././fightkit') = require('.././fightkit')
  const hp = bot.health ?? 0
  if (hp >= minHp) return null
  const apple = !kit.hasEffect(bot, 'absorption') && hp <= 8 &&
    (bot.inventory.items().find(i => i.name === 'enchanted_golden_apple') || bot.inventory.items().find(i => i.name === 'golden_apple'))
  const potion = hp <= 10 && (kit.findPotion(bot, 'healing', { splash: false }) || kit.findPotion(bot, 'regeneration', { splash: false }))
  const pick = apple || potion
  if (pick) {
    session.eating = true
    try { if (await kit.consume(bot, pick, apple ? 'absorption' : null)) return pick.name } finally { session.eating = false }
  }
  if ((bot.food ?? 0) < 20 && hasFood(session)) {
    session.eating = true
    try {
      const r = await (require('.././actions') as typeof import('.././actions')).eat(session, {})
      if (r && r.ate) return r.ate
    } catch {} finally { session.eating = false }
  }
  return null
}

function holdMouth (session, ctl) {
  const entry = ctl && ctl.entry
  if (!entry || ctl.aborted || session.current === entry) return
  if (!session.current || session.current.name === 'wait') session.current = entry
}

async function holdOut (session, ctl, { kind, box = null, minHp, deadline, note, topY = null, stayIn = false }: any) {
  const bot = session.bot
  const fortify: typeof import('.././fortify') = require('.././fortify')
  const flee: typeof import('.././flee') = require('.././flee')
  const st: any = { ate: [], patched: 0, breaches: 0, why: null }
  const top = kind === 'pillar' && stayIn ? bot.entity.position.floored() : null
  const canShoot = h => h.doc.range && h.d <= h.doc.range && (require('.././assess') as typeof import('.././assess')).inSight(bot, h.e)
  let lastHp = bot.health ?? 0
  let hurtAt = 0
  const hurtTimes = []
  let lastPatch = 0
  while (!ctl.aborted) {
    holdMouth(session, ctl)
    const hp = bot.health ?? 0
    if (hp <= 0) { st.why = 'died'; break }
    if (hp < lastHp) { hurtAt = gameClock.now(); hurtTimes.push(hurtAt) }
    lastHp = hp
    if (hp >= minHp) {
      // Вылечился — доесть до 18 перед выходом, если есть что: снаружи бой.
      if ((bot.food ?? 0) < 18 && hasFood(session)) {
        const got = await healStep(session, ctl, 21)
        if (got) st.ate.push(got)
      }
      st.why = 'healed'
      break
    }
    if (gameClock.now() >= deadline) { st.why = 'timeout'; break }
    // Стены. Нору латает её караул (armShelterGuard); коробку — здесь.
    if (kind === 'box' && box) {
      const enc = fortify.enclosure(bot, box.cell)
      if (!enc.sealed && gameClock.now() - lastPatch > 400) {
        st.breaches++
        lastPatch = gameClock.now()
        const n = await fortify.refugePatch(bot, box, { ctl })
        st.patched += n
        if (!n && !st.noFill && !(require('.././build') as typeof import('.././build')).pickFiller(bot, { steady: true })) { st.noFill = true; note('латать нечем — коробка открыта') }
      }
    }
    // Бьют внутри закрытого укрытия — кто-то внутри или рядом с дырой, которую
    // не заложить: сидеть дальше значит умереть на месте.
    const closeFoe = flee.hostilesAround(bot, 3).find(h => refugeFoe(bot, h.e, session) && h.d < 2.2)
    if (gameClock.now() - hurtAt < 700 && closeFoe && kind !== 'open') {
      const sealedNow = kind === 'box' && box ? fortify.enclosure(bot, box.cell).sealed : true
      // Один удар в закрытой коробке — это чаще стрела, пущенная до крыши (E:
      // «вскрыли» при целой коробке): вскрыли — если бьют снова за 3 с.
      const again = hurtTimes.filter(t => gameClock.now() - t < 3000).length >= 2
      if ((sealedNow && again) || st.breaches >= 6) { st.why = 'breached'; st.by = closeFoe.e.name; break }
    }
    // На столбе: достают — стрелок видит или бьют — слезать и бежать.
    if (kind === 'pillar') {
      if (topY !== null && bot.entity.position.y < topY - 0.6 && !st.fell) { st.fell = true; note(`со столба упал: ноги y${bot.entity.position.y.toFixed(1)} при верхе ${topY}`) }
      const shot = refugeThreats(bot, session).some(canShoot)
      if (shot) { st.why = 'breached'; break }
      if (gameClock.now() - hurtAt < 700) {
        // Достают снизу — выше, пока есть блоки (до +2), и только потом слезать. Горение/магма — не повод растить столб (W13-3b).
        if (!isOnFire(bot) && !isOnHotFloor(bot) && (st.raised || 0) < 2 && (require('.././pack') as typeof import('.././pack')).buildCount(bot, worlds.worldOf(bot)) > 0) {
          let r = null
          try { r = await (require('.././build') as typeof import('.././build')).towerUp(bot, ctl, 1, { sneak: true, fast: true }) } catch {}
          if (r && r.placed) { st.raised = (st.raised || 0) + 1; note('достают — столб выше'); hurtAt = 0; continue }
        }
        st.why = 'breached'; break
      }
    }
    // На открытом месте (после бегства): подошли — снова бежать.
    if (kind === 'open') {
      // Ходячий ближе 7 бл. — до удара ~2.4 с (зомби): кусок уже не доесть.
      // Стрелок видит — тоже бежать (из-под прицела), а не есть под стрелами.
      const hs = refugeThreats(bot, session)
      const near = hs.filter(h => h.doc.radius > 0 && h.d < 7)
      const aimed = hs.some(h => h.doc.range && h.d <= h.doc.range && (require('.././assess') as typeof import('.././assess')).inSight(bot, h.e))
      if (near.length || aimed) { st.why = 'contact'; break }
    }
    const got = await healStep(session, ctl, minHp)
    if (got) { st.ate.push(got); continue }
    // Лечиться нечем: сытость ниже 18 — регенерации нет (FoodData.tick).
    if ((bot.food ?? 0) < 18 && !hasFood(session)) { st.why = 'no_food'; break }
    await sleep(250)
  }
  if (!st.why) st.why = ctl.aborted ? 'aborted' : 'stopped'
  if (top && !ctl.aborted && (bot.health ?? 0) > 0 && !st.fell && st.why !== 'breached') {
    const me = bot.entity.position, cell = me.floored()
    if (cell.x === top.x && cell.z === top.z && me.y >= top.y - .1 &&
        bot.blockAt(me.offset(0, -.2, 0))?.boundingBox === 'block' && !bot.entity.isInLava && !isOnFire(bot) && !isOnHotFloor(bot)) {
      st.safeTop = !refugeThreats(bot, session).some(h => canShoot(h) || h.swelling ||
        (h.doc.radius > 0 && h.d <= h.doc.radius + 1 && h.e.position.y + (h.e.height || 1.8) >= me.y))
    }
  }
  return st
}

async function planksFromLogs (session, ctl, logs = 2) {
  const bot = session.bot
  const log = bot.inventory.items().find(i => /_(log|stem)$/.test(i.name) && !/^stripped_/.test(i.name)) ||
    bot.inventory.items().find(i => /_(log|stem)$/.test(i.name))
  if (!log) return 0
  const plank = log.name.replace(/^stripped_/, '').replace(/_(log|stem)$/, '_planks')
  if (!session.mcData.itemsByName[plank]) return 0
  const before = bot.inventory.items().filter(i => i.name === plank).reduce((n, i) => n + i.count, 0)
  try {
    await (require('.././actions') as typeof import('.././actions')).craft(session, ctl, { item: plank, count: before + Math.min(logs, log.count) * 4, spendReserve: true })
  } catch {}
  const after = bot.inventory.items().filter(i => i.name === plank).reduce((n, i) => n + i.count, 0)
  return Math.max(0, after - before)
}

async function takeNiche (session, ctl, a, step) {
  const bot = session.bot
  const fortify: typeof import('.././fortify') = require('.././fortify')
  await fortify.landed(bot, 600)
  const feet = fortify.feetCell(bot)
  const near = a.nearest ? (require('.././flee') as typeof import('.././flee')).hostilesAround(bot, 16).find(h => h.e.name === a.nearest.name) : null
  const plan = fortify.nichePlan(bot, feet, { away: near ? near.e.position : null })
  if (!plan) { step('ниша: здесь не вкопаться'); return null }
  try { await fortify.centerInCell(bot, 500) } catch {}
  const r = await fortify.takeNicheBody(bot, feet, plan, { ctl, toward: near ? near.e.position : null })
  step(`ниша: вкопал ${r.dug}/2, поставил ${r.placed}${r.steps.length ? ' — ' + r.steps.slice(0, 2).join('; ') : ''}`)
  if (!r.box) return null
  const b = r.box
  for (let k = 0; k < 2 && !ctl.aborted && !fortify.enclosure(bot, b.cell).sealed; k++) {
    b.placed += await fortify.refugePatch(bot, b, { ctl })
    if (!fortify.enclosure(bot, b.cell).sealed) await sleep(300)
  }
  const enc = fortify.enclosure(bot, b.cell)
  step(`ниша: стен ${enc.walls}/4, крыша ${enc.roof ? 'есть' : 'нет'}`)
  if (!enc.sealed) return null
  session.shelterBox = b.cell
  return b
}

// Честно поставить опорный блок на уступе (cell + side + (0,-1,0)): сначала напрямую, если видна грань,
// иначе пригнувшись (sneak) к краю блока под ногами, пока прицел не увидит боковую грань пола (W11 Slot 2).
async function placeEdgeFooting (bot, cell, side, ctl): Promise<boolean> {
  if (ctl?.aborted || (bot.health ?? 0) <= 0) return false
  const footPos = cell.plus(side).offset(0, -1, 0)
  const floorPos = cell.offset(0, -1, 0)
  if (bot.blockAt(footPos)?.boundingBox === 'block') return true
  const direct = await placeBlockAt(bot, footPos, { timeoutMs: 650, honest: true, steady: true, ctl }).catch(() => ({ ok: false }))
  if (direct.ok || bot.blockAt(footPos)?.boundingBox === 'block') return true
  if (ctl?.aborted || (bot.health ?? 0) <= 0) return false
  const pick: typeof import('.././pick') = require('.././pick')
  const { waitForBlock }: typeof import('.././build') = require('.././build')
  const fortify: typeof import('.././fortify') = require('.././fortify')
  const filler = pickFiller(bot, { steady: true })
  if (!filler) return false
  try {
    if (!bot.heldItem || bot.heldItem.type !== filler.type) await withTimeout(bot.equip(filler, 'hand'), 1500)
  } catch { return false }
  if (ctl?.aborted) return false
  let placed = false
  try {
    bot.setControlState('sneak', true)
    const yaw = Math.atan2(-side.x, -side.z)
    await bot.look(yaw, 0.85, true).catch(() => {})
    let pt = pick.faceAim(bot, floorPos, side)
    if (!pt) {
      bot.setControlState('forward', true)
      const until = gameClock.now() + 480
      while (!ctl?.aborted && (bot.health ?? 0) > 0 && gameClock.now() < until && !pt) {
        await sleep(40)
        pt = pick.faceAim(bot, floorPos, side)
      }
      bot.setControlState('forward', false)
    }
    if (pt && !ctl?.aborted && (bot.health ?? 0) > 0) {
      const ref = bot.blockAt(floorPos)
      if (ref && typeof bot._genericPlace === 'function') {
        await bot.lookAt(pt, true).catch(() => {})
        await bot._genericPlace(ref, side, { forceLook: 'ignore', swingArm: 'right', delta: pt.minus(floorPos) }).catch(() => {})
        placed = await waitForBlock(bot, footPos, 650)
      } else {
        const r = await placeBlockAt(bot, footPos, { timeoutMs: 650, honest: true, steady: true, ctl }).catch(() => ({ ok: false }))
        placed = !!(r.ok || bot.blockAt(footPos)?.boundingBox === 'block')
      }
    }
    if (!ctl?.aborted && (bot.health ?? 0) > 0) await fortify.centerInCell(bot, 400, cell, ctl).catch(() => {})
  } finally {
    try { bot.setControlState('forward', false) } catch {}
    try { bot.setControlState('sneak', false) } catch {}
  }
  return placed || bot.blockAt(footPos)?.boundingBox === 'block'
}

// Экстренный щит/заглушка в 1–2 блока со стороны видимого стрелка (скелет/ведьма) или наступающего моба в 1×2 штреке (пиглин/брут/зомби, W11/W14-2b).
async function emergencyCoverWall (session, ctl, shooter, step, { item = null }: any = {}): Promise<{ placed: number; blocked: boolean; sealed: boolean }> {
  const bot = session.bot
  if (!bot?.entity?.position || !shooter?.e?.position || ctl?.aborted || (bot.health ?? 0) <= 0) return { placed: 0, blocked: false, sealed: false }
  const nether = worlds.worldOf(bot) === 'the_nether'
  const chosenItem = item || (nether ? blastResistantFiller(bot, 2)?.item?.name : null) || null
  if (!chosenItem && !pickFiller(bot, { steady: true })) return { placed: 0, blocked: false, sealed: false }
  const fortify: typeof import('.././fortify') = require('.././fortify')
  const assess: typeof import('.././assess') = require('.././assess')
  const cell = standCellOf(bot)
  const dx = shooter.e.position.x - (cell.x + 0.5)
  const dz = shooter.e.position.z - (cell.z + 0.5)
  const side = Math.abs(dx) >= Math.abs(dz)
    ? new Vec3Ctor(dx >= 0 ? 1 : -1, 0, 0)
    : new Vec3Ctor(0, 0, dz >= 0 ? 1 : -1)
  let placed = 0
  if (!isLedgeFullCube(bot.blockAt(cell.plus(side))) && !wallHasSupport(bot, cell, side)) {
    if (await placeEdgeFooting(bot, cell, side, ctl)) placed++
  }
  const foeName = String(shooter.e.name || '')
  const dist = shooter.d ?? shooter.e.position.distanceTo(bot.entity.position)
  if (dist <= 2.0 && !/^(creeper|piglin_brute)$/.test(foeName) && typeof fortify.shove === 'function') {
    await fortify.shove(bot, cell.plus(side), 2.1).catch(() => {})
  }
  for (const dy of [0, 1]) {
    if (ctl?.aborted || (bot.health ?? 0) <= 0) break
    const p = cell.plus(side).offset(0, dy, 0)
    if (bot.blockAt(p)?.boundingBox === 'block') continue
    const r = await placeBlockAt(bot, p, { timeoutMs: 700, honest: true, steady: true, item: chosenItem, ctl }).catch(() => ({ ok: false }))
    if (r.ok) placed++
  }
  const sealed = bot.blockAt(cell.plus(side))?.boundingBox === 'block' && bot.blockAt(cell.plus(side).offset(0, 1, 0))?.boundingBox === 'block'
  const blocked = sealed || !assess.inSight(bot, shooter.e)
  if (placed > 0 && step) step(`заслон от ${foeName}: ${placed} бл.${sealed ? ', проход запечатан' : blocked ? ', линия огня закрыта' : ''}`)
  return { placed, blocked, sealed }
}

// Собрать коробку строго из взрывоустойчивого блока (cobblestone/blackstone/cobbled_deepslate/basalt/nether_bricks) в Аду (W14-2a, Slot 1).
async function placeBlastBox (bot, cell, { toward = null, ctl = null, item, budgetMs = 4500 }: any) {
  const fortify: typeof import('.././fortify') = require('.././fortify')
  const t0 = gameClock.now()
  if (typeof fortify.centerInCell === 'function') await fortify.centerInCell(bot, 500, cell, ctl).catch(() => {})
  const plan = typeof fortify.refugePlan === 'function' ? fortify.refugePlan(bot, cell, toward) : []
  let placed = 0
  const failed: string[] = []
  for (const st of plan) {
    if (ctl?.aborted || (bot.health ?? 0) <= 0) break
    if (gameClock.now() - t0 > budgetMs) { failed.push('стройка дольше ' + Math.round(budgetMs / 1000) + ' с'); break }
    if (bot.blockAt(st.pos)?.boundingBox === 'block') continue
    try {
      const hasBlast = !!bot.inventory?.items?.().some((i: any) => i?.name === item && i.count > 0)
      const useItem = hasBlast ? item : (blastResistantFiller(bot, 1)?.item?.name || null)
      if (st.kind !== 'support' && typeof fortify.landed === 'function') await fortify.landed(bot, 600)
      const r = st.kind === 'support' && typeof fortify.jumpPlace === 'function'
        ? await fortify.jumpPlace(bot, st.pos, { ctl, item: useItem })
        : await placeBlockAt(bot, st.pos, { timeoutMs: 800, honest: true, steady: true, item: useItem, ctl })
      if (r?.ok && !r.already) placed++
      else if (!r?.ok) failed.push(`${st.kind}: ${r?.reason || 'не встал'}`)
    } catch (e: any) { failed.push(`${st.kind}: ${e?.message || e}`) }
  }
  const enc = typeof fortify.enclosure === 'function' ? fortify.enclosure(bot, cell) : { walls: 0, roof: false, open: [], sealed: false }
  return { placed, cell, item, plan: plan.map((s: any) => s.pos), kinds: plan.map((s: any) => s.kind), failed: failed.length ? failed : undefined, ...enc }
}

async function takeBox (session, ctl, a, step, report = (_box: any) => {}) {
  const bot = session.bot
  const fortify: typeof import('.././fortify') = require('.././fortify')
  const target = a.cell
  if (!target || ctl.aborted || (bot.health ?? 0) <= 0) return null
  const toward = a.nearest
    ? (require('.././flee') as typeof import('.././flee')).hostilesAround(bot, 16).find(h => h.e.name === a.nearest.name)?.e.position
    : (a.shooters > 0 ? refugeThreats(bot, session, 16).find(h => h.doc.range && h.d <= h.doc.range)?.e.position : null) || null
  // Клетка в том же столбце (на блок ниже/выше ног) — тело ещё в прыжке после выхода из воды или рывка: дождаться пола,
  // а не «идти» к ней (trap2 02.10, вода: «к клетке (0 бл.) — до клетки не дошёл», откат на столб под трезубцем).
  {
    const f = standCellOf(bot)
    if (!target.cell.equals(f) && target.cell.x === f.x && target.cell.z === f.z) await fortify.landed(bot, 1200)
  }
  if (!target.cell.equals(standCellOf(bot))) {
    step(`к клетке у стены: ${target.cell.x},${target.cell.y},${target.cell.z} (${target.dist} бл.)`)
    // Шагом по прямой, не pathfinder'ом: у мобов его путь дорог (обход мобов),
    await stepTo(bot, ctl, target.cell, 1500)
    const curStand = standCellOf(bot)
    if (!curStand.equals(target.cell) && !fortify.feetCell(bot).equals(target.cell)) {
      // Не дошёл — строиться там, где стою, если тут годится (включая расширение на уступе и dirt_path, W13-3c).
      const here = typeof fortify.refugeNeed === 'function' ? fortify.refugeNeed(bot, curStand) : null
      if (here && here.blocks <= a.blocks) {
        target.cell = curStand
      } else {
        const ledge = ledgeBoxPlan(bot, curStand, a.blocks)
        if (!ledge) { step('до клетки не дошёл'); return null }
        target.cell = curStand
        target.footings = ledge.footings
        target.ledge = true
        target.partialFloor = ledge.partialFloor
      }
    }
  }
  // Уступ/столб 1×1: расширить опору для стен (со стороны стрелка/угрозы первой и сразу закрыть его стенкой).
  if (target.footings?.length && !ctl.aborted && (bot.health ?? 0) > 0) {
    const score = s => toward ? s.x * (toward.x - target.cell.x - 0.5) + s.z * (toward.z - target.cell.z - 0.5) : 0
    const ordered = target.footings.slice().sort((x, y) => score(y) - score(x))
    let laidFoot = 0
    for (let idx = 0; idx < ordered.length && !ctl.aborted && (bot.health ?? 0) > 0; idx++) {
      const s = ordered[idx]
      const ok = await placeEdgeFooting(bot, target.cell, s, ctl)
      if (!ok) continue
      laidFoot++
      // Сторона к угрозе: сразу закрыть 2 блока стены, чтобы оборвать обстрел до расширения остальных сторон.
      if (idx === 0 && toward && score(s) > 0) {
        for (const dy of [0, 1]) {
          if (ctl.aborted || (bot.health ?? 0) <= 0) break
          const wp = target.cell.plus(s).offset(0, dy, 0)
          if (bot.blockAt(wp)?.boundingBox !== 'block') {
            await placeBlockAt(bot, wp, { timeoutMs: 700, honest: true, steady: true, ctl }).catch(() => {})
          }
        }
      }
    }
    if (laidFoot) step(`уступ: подложил опору ${laidFoot}/${ordered.length}`)
    await fortify.centerInCell(bot, 400, target.cell, ctl).catch(() => {})
  }
  // Walls/roof cannot shelter a body from an attacker already inside. Recheck
  // the actual fallback cell before digging its floor or claiming sealed cover.
  const occupied = (box: any = { cell: fortify.feetCell(bot), placed: 0 }) => {
    const cell = fortify.feetCell(bot)
    if (ctl.aborted || (bot.health ?? 0) <= 0 || (typeof fortify.refugeNeed === 'function' && !fortify.refugeNeed(bot, cell))) return null
    const intruder = (require('.././flee') as typeof import('.././flee')).hostilesAround(bot, 3).find(h => refugeFoe(bot, h.e, session) &&
      ((require('.././pick') as typeof import('.././pick')).aim(bot, h.e)?.point || (require('../combat') as typeof import('../combat')).liveAttacker(session)?.id === h.e.id) &&
      [cell, cell.offset(0, 1, 0)].some(p => occupiedByEntity({ entity: bot.entity, entities: { [h.e.id]: h.e } }, p)))
    if (!intruder) return null
    const breached = { ...box, cell, intruder: intruder.e.name }
    step(`${intruder.e.name} внутри коробки — крышу не ставлю, выхожу`)
    report({ ...breached, ...fortify.enclosure(bot, cell) })
    return breached
  }
  const before = occupied()
  if (before) return before
  const useBlast = a.nether && a.blastFiller && typeof placeBlockAt === 'function' && typeof fortify.refugePlan === 'function' &&
    typeof bot.blockAt === 'function' && (a.ghastThreat || (a.blastBlocks ?? 0) >= (target.blocks ?? 10))
  const b: Awaited<ReturnType<typeof fortify.refugeBox>> & { sunk?: boolean } = useBlast
    ? await placeBlastBox(bot, target.cell, { toward, ctl, item: a.blastFiller })
    : await fortify.refugeBox(bot, target.cell, { toward, ctl })
  // Не закрылась — ещё до двух заходов латания (зомби отходит из клетки стены).
  for (let k = 0; k <= 2; k++) {
    const breach = occupied(b)
    if (breach) return breach
    if (k === 2 || ctl.aborted || fortify.enclosure(bot, b.cell).sealed) break
    b.placed += await fortify.refugePatch(bot, b, { ctl })
    if (!fortify.enclosure(bot, b.cell).sealed) await sleep(300)
  }
  // Стены целы, а крыша не встала (на неполном полу вроде dirt_path refugePlan пропускает крышу, или подпорка не встала):
  // пробуем поставить крышу напрямую / через подпорку в прыжке, и только затем осесть на 1 блок (W13-3c, Slot 1).
  {
    const e0 = fortify.enclosure(bot, b.cell)
    if (!e0.sealed && e0.walls === 4 && !e0.roof && !ctl.aborted && (bot.health ?? 0) > 0 && typeof placeBlockAt === 'function' && typeof bot.blockAt === 'function') {
      const roofPos = b.cell.offset(0, 2, 0)
      const hasRoofLean = LEDGE_SIDES.some(s => isLedgeFullCube(bot.blockAt(roofPos.plus(s)))) || isLedgeFullCube(bot.blockAt(b.cell.offset(0, 3, 0)))
      if (!hasRoofLean) {
        for (const s of LEDGE_SIDES) {
          if (ctl.aborted) break
          const sup = b.cell.plus(s).offset(0, 2, 0)
          if (bot.blockAt(sup)?.boundingBox === 'block') break
          const rSup = typeof fortify.jumpPlace === 'function'
            ? await fortify.jumpPlace(bot, sup, { ctl, item: b.item }).catch(() => ({ ok: false }))
            : await placeBlockAt(bot, sup, { timeoutMs: 800, honest: true, steady: true, item: b.item, ctl }).catch(() => ({ ok: false }))
          if (rSup?.ok) { b.placed = (b.placed || 0) + 1; break }
        }
      }
      if (!ctl.aborted && (bot.health ?? 0) > 0 && !fortify.enclosure(bot, b.cell).roof) {
        const rRoof = await placeBlockAt(bot, roofPos, { timeoutMs: 800, honest: true, steady: true, item: b.item, ctl }).catch(() => ({ ok: false }))
        if (rRoof?.ok) b.placed = (b.placed || 0) + 1
      }
    }
    const e1 = fortify.enclosure(bot, b.cell)
    if (!e1.sealed && e1.walls === 4 && !e1.roof && !ctl.aborted && !worlds.worldOf(bot).includes('end')) {
      const low = await fortify.sinkRoof(bot, b.cell, { ctl, why: w => step(`осесть не вышло: ${w}`) })
      if (low) { step('крыша не встала — осел на 1 и закрылся на уровне головы'); b.cell = low; b.sunk = true }
    }
  }
  const enc = fortify.enclosure(bot, b.cell)
  step(`коробка: поставил ${b.placed}, стен ${enc.walls}/4, крыша ${enc.roof ? 'есть' : 'нет'}${b.failed ? ` — ${b.failed.slice(0, 2).join('; ')}` : ''}`)
  report({ ...b, ...enc })
  // С открытой стороной это не укрытие, а угол: через неё бьют, пока ешь
  if (!enc.sealed) return null
  session.shelterBox = b.cell
  return b
}

async function stepTo (bot, ctl, cell, ms = 1500) {
  const fortify: typeof import('.././fortify') = require('.././fortify')
  try { bot.pathfinder.setGoal(null) } catch {}
  const until = gameClock.now() + ms
  try {
    // s1c-A-1: six ghast fireballs killed the body at 0.0 s of "to the wall cell", the step reported "not reached" at 37.8 s
    // (after the respawn). A dead body does not walk (S4d 07.10).
    while (gameClock.now() < until && !ctl.aborted && (bot.health ?? 0) > 0 && !fortify.feetCell(bot).equals(cell)) {
      const p = bot.entity.position
      const dx = cell.x + 0.5 - p.x
      const dz = cell.z + 0.5 - p.z
      await bot.look(Math.atan2(-dx, -dz), 0, true).catch(() => {})
      bot.setControlState('forward', true)
      bot.setControlState('jump', cell.y > Math.floor(p.y + 1e-3) && bot.entity.onGround)
      await sleep(50)
    }
  } finally { try { bot.clearControlStates() } catch {} }
  await fortify.landed(bot, 600)
  return fortify.feetCell(bot).equals(cell)
}

const SIT_CAP_MS = 9.5 * 60000

function outsideDanger (bot, at, { untilDawn = false, session = bot._ndGuard?.session, shooters = new Set() }: any = {}) {
  const spatial = process.env.ND_REFUGE_SPATIAL_EXIT === '1' && !untilDawn
  let hs = refugeThreats(bot, session, spatial ? 18 : 16)
  const RANGED_OUTSIDE = /^(skeleton|stray|bogged|parched|pillager|witch)$/
  if (spatial) {
    const held = new Set(shooters)
    shooters.clear()
    hs = hs.filter(h => {
      if (!RANGED_OUTSIDE.test(h.e.name)) return true
      const lim = h.e.name === 'witch' ? (held.has(h.e.id) ? 14 : 12) : (held.has(h.e.id) ? 18 : 16)
      const danger = h.d <= lim && (require('.././assess') as typeof import('.././assess')).inSight(bot, h.e)
      if (danger) shooters.add(h.e.id)
      return danger
    })
  }
  const hp = bot.health ?? 0
  // Ходячие у самых стен (≤ 6 бл. по горизонтали от клетки) — выйти значит в их руки. Бродящие дальше — не повод
  const horiz = h => Math.hypot(h.e.position.x - (at.x + 0.5), h.e.position.z - (at.z + 0.5))
  // Двое в 10 бл. — снова найдут (trap2 с «2 в 12» — 26/30, trap3–4 с «у стен ≤ 6» — выходил к ним); один — если
  // у самой стены и хп мало.
  const walkers = hs.filter(h => h.doc.radius > 0 && horiz(h) <= 10 && Math.abs(h.e.position.y - at.y) <= 4)
  const close = walkers.filter(h => horiz(h) <= 6)
  if (walkers.length >= 2 || (close.length && hp < 12)) return `ходячих ${walkers.length} в 10 бл.`
  if (hs.some(h => h.e.name === 'creeper' && h.d <= 8)) return 'крипер у стен'
  // Стрелок (включая ведьму до 12 бл.) в своей дальности: на выходе первая же стрела/зелье.
  if (hs.some(h => RANGED_OUTSIDE.test(h.e.name) && h.d <= (h.e.name === 'witch' ? 12 : (spatial ? 18 : 16)))) return 'стрелок рядом'
  if (hs.some(h => h.doc.range && h.d <= h.doc.range && (require('.././assess') as typeof import('.././assess')).inSight(bot, h.e))) return 'стрелок на виду'
  const t = bot.time && typeof bot.time.timeOfDay === 'number' ? bot.time.timeOfDay : 6000
  const night = t >= 12542 && t <= 23459
  // До рассвета (кампания уже решила: ночь наверху) — без проверки неба: листва над коробкой — не крыша от мобов
  // (trap4 02.10: «до рассвета» вышел через 16 с в лесу).
  if (night && untilDawn && worlds.worldOf(bot) === 'overworld') return 'ночь — до рассвета'
  if (night && hp < 12 && worlds.worldOf(bot) === 'overworld' && openSkyOver(bot, at)) return `ночь наверху, хп ${aliveHp(hp)}`
  // Рассвет (23459…600) при хп < 8: зомби и скелеты ещё не сгорели (горят по яркости, не сразу) — выход к ним на 5 хп
  // и охота = смерть (trapJ 03.10, lowhp ×2: сидел до 23460, вышел, зомби в 8 бл. → смерть). Сидеть до утра (≤ SIT_CAP).
  if (hp < 8 && (t > 23459 || t < 600) && worlds.worldOf(bot) === 'overworld' && openSkyOver(bot, at)) return `рассвет, хп ${aliveHp(hp)} — пока не сгорят`
  // ND_REFUGE_SIT2=1: ночью наверху сидеть и при хп < 16 или без еды — без еды не вылечиться, а ночью мобы прибывают
  // (camp1 02.10: коробка NO_FOOD на 12 хп — выход к пауку, скелет добил; столб NO_FOOD на 5 — слез и умер).
  if (process.env.ND_REFUGE_SIT2 === '1' && night && worlds.worldOf(bot) === 'overworld' && openSkyOver(bot, at) &&
    (hp < 16 || !bot.inventory.items().some(i => /^(cooked_|bread|baked_potato|golden_carrot|apple|carrot|melon_slice|sweet_berries|beef|porkchop|mutton|rabbit|cod|salmon)/.test(i.name)))) return `ночь наверху, хп ${aliveHp(hp)}, без еды или ранен`
  return null
}

function openSkyOver (bot, at) {
  for (let dy = 3; dy <= 24; dy++) {
    const b = bot.blockAt(at.offset(0, dy, 0))
    if (b && b.boundingBox === 'block' && !/leaves|_log$|_wood$|mushroom_block/.test(b.name)) return false
  }
  return true
}

async function sitTight (session, ctl, { at, t0, box = null, step, untilDawn = false }: any) {
  const bot = session.bot
  const fortify: typeof import('.././fortify') = require('.././fortify')
  const s0 = gameClock.now()
  const shooters = new Set()
  const spatial = process.env.ND_REFUGE_SPATIAL_EXIT === '1' && !untilDawn
  let why = outsideDanger(bot, at, { untilDawn, session, shooters })
  if (!why) return { sat: 0 }
  step(`снаружи опасно (${why}) — сижу`)
  let clearSince = 0
  let lastPatch = 0
  let failedPatches = 0
  // Не до рассвета — не дольше 3 мин: под землёй мобы не горят, а ждать «пока уйдут» можно бесконечно.
  const t = bot.time && typeof bot.time.timeOfDay === 'number' ? bot.time.timeOfDay : 6000
  const night = t >= 12542 && t <= 23459 && worlds.worldOf(bot) === 'overworld'
  const nightSky = night && openSkyOver(bot, at)
  const cap = (nightSky && ((bot.health ?? 0) < 12 || process.env.ND_REFUGE_SIT2 === '1')) || (night && untilDawn) ? SIT_CAP_MS : Math.min(SIT_CAP_MS, gameClock.now() - t0 + 180000)
  while (!ctl.aborted && (bot.health ?? 0) > 0 && gameClock.now() - t0 < cap) {
    holdMouth(session, ctl)
    if (box && gameClock.now() - lastPatch > 600 && !fortify.enclosure(bot, box.cell).sealed) {
      lastPatch = gameClock.now()
      let n = 0
      try { n = await fortify.refugePatch(bot, box, { ctl }) } catch {}
      // Дыру не заложить (нечем, моб в клетке стены) — сидеть в открытой коробке незачем.
      if (!n && !fortify.enclosure(bot, box.cell).sealed && ++failedPatches >= 5) { step('коробку не залатать — не сижу'); break }
    }
    await healStep(session, ctl, 20).catch(() => null)
    const w = outsideDanger(bot, at, { untilDawn, session, shooters })
    if (spatial && !w) break
    if (w) { why = w; clearSince = 0 } else if (!clearSince) clearSince = gameClock.now()
    // Стихло 8 с подряд — выходить.
    if (clearSince && gameClock.now() - clearSince >= 8000) break
    await sleep(500)
  }
  const sat = gameClock.now() - s0
  step(`сидел ${Math.round(sat / 1000)} с${gameClock.now() - t0 >= cap ? ' — до предела' : ''}`)
  return { sat, why }
}

async function waitClear (session, ctl, at, { deadline, reach = 3, step }: any) {
  const bot = session.bot
  const flee: typeof import('.././flee') = require('.././flee')
  const t0 = gameClock.now()
  const near = () => flee.hostilesAround(bot, 12).some(h => refugeFoe(bot, h.e, session) && h.doc.radius > 0 &&
    Math.hypot(h.e.position.x - (at.x + 0.5), h.e.position.z - (at.z + 0.5)) <= reach &&
    h.e.position.y - at.y >= -1 && h.e.position.y - at.y <= 4)
  if (!near()) return true
  while (!ctl.aborted && gameClock.now() < deadline && (bot.health ?? 0) > 0 && near()) {
    // Ждём сытыми: доесть, пока стоят.
    holdMouth(session, ctl)
    await healStep(session, ctl, 21).catch(() => null)
    await sleep(400)
  }
  const ok = !near()
  if (step) step(`у выхода ждал ${Math.round((gameClock.now() - t0) / 1000)} с${ok ? '' : ' — не ушли, выхожу'}`)
  return ok
}

async function leaveBox (session, ctl, b, hold, step) {
  const bot = session.bot
  const fortify: typeof import('.././fortify') = require('.././fortify')
  const live = () => !ctl.aborted && (bot.health ?? 0) > 0
  session.shelterBox = null
  if (hold.why === 'died' || (bot.health ?? 0) <= 0) return null
  // Отход оборвали (новое намерение, чат, смерть) — стены не ломать и не выходить: решает тот, кто оборвал.
  if (!live()) return null
  if (!bot.entity.position.floored().equals(b.cell) && !fortify.feetCell(bot).equals(b.cell)) return { ok: true, note: 'уже снаружи' }
  const foes = (require('.././flee') as typeof import('.././flee')).hostilesAround(bot, 12).filter(h => refugeFoe(bot, h.e, session))
  const away = foes.length ? foes[0].e.position : null
  let r = null
  // Ниша: выйти тем же проёмом — выломать свои 2 блока и шагнуть.
  if (b.front) {
    let ok = true
    for (const y of [1, 0]) {
      if (!live()) return null
      if (fortify.solidAt(bot, b.front.offset(0, y, 0))) ok = (await fortify.breakBlock(bot, b.front.offset(0, y, 0), { maxMs: 4000 })) && ok
    }
    if (!live()) return null
    if (ok) {
      try {
        await bot.lookAt(b.front.offset(0.5, 1.2, 0.5), true)
        if (!live()) return null
        bot.setControlState('forward', true)
        await sleep(400)
      } catch {} finally { try { bot.setControlState('forward', false) } catch {} }
      return live() ? { ok: true, front: true } : null
    }
  }
  try {
    r = await fortify.breakOut(bot, b.cell, { away }, { onHole: () => {
      // The current head dig may finish after cancellation; do not start the feet dig.
      if (!live()) throw new Error('выход отменён')
      return false
    } })
  } catch (e) { r = { ok: false, steps: [e.message] } }
  if (!live()) return null
  if (r.ok) {
    try {
      await bot.lookAt(r.exit.offset(0.5, 1.2, 0.5), true)
      if (!live()) return null
      bot.setControlState('forward', true)
      await sleep(350)
    } catch {} finally { try { bot.setControlState('forward', false) } catch {} }
  } else {
    step(`выход из коробки: ${(r.steps || []).join('; ')}`)
    // Вбок некуда (коробка в яме, за стенами порода) — вверх, как из норы:
    // крышу долой и столбом (exitShelter).
    try {
      const up = await exitShelter(session, ctl, { depth: 1 })
      step(`выход вверх: ${up.out ? 'вышел' : up.stopped || 'не вышел'}`)
      r = { ok: !!up.out, up: true }
    } catch (e) { step(`выход вверх: ${e.message}`) }
  }
  return live() ? r : null
}

function shoreRoute (bot, { radius = 16, rise = 6, drop = 4, foes = [] }: any = {}) {
  const start = bot.entity.position.floored()
  const key = p => `${p.x},${p.y},${p.z}`
  const water = (require('.././movement') as typeof import('.././movement')).waterCell
  const passable = b => !!b && b.boundingBox === 'empty' && !/lava/.test(b.name)
  const queue = [{ p: start, parent: -1, n: 0 }]
  const seen = new Set([key(start)])
  const sides = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)]
  let best = null
  // Ближний берег важнее тихого: в воде тело ~1.96 бл/с даже со спринтом (prismarine-physics), трезубец 8 хп раз в 2 с
  // (codex-lab/surv-mobs/MOBS.md §3) — штраф за врага у берега мягкий, на суше утопленник медленнее нас вдвое.
  const danger = p => {
    let c = 0
    for (const f of foes) {
      const d = Math.hypot(f.x - (p.x + 0.5), f.z - (p.z + 0.5))
      if (d < 4) c += (4 - d) * 1.5
    }
    return c
  }
  for (let i = 0; i < queue.length && queue.length < 6000; i++) {
    const { p } = queue[i]
    const feet = bot.blockAt(p)
    const head = bot.blockAt(p.offset(0, 1, 0))
    const floor = bot.blockAt(p.offset(0, -1, 0))
    if (i > 0 && passable(feet) && passable(head) && !water(feet) && !water(head) && floor && floor.boundingBox === 'block' && !water(floor) &&
      !/^(magma_block|campfire|soul_campfire|cactus|sweet_berry_bush|pointed_dripstone|powder_snow)$/.test(floor.name) && !/fire|lava/.test(feet.name)) {
      // Путь до берега: опасность у пути — по точкам пути.
      let k = i
      let pathDanger = 0
      while (queue[k].parent >= 0) { pathDanger += danger(queue[k].p) * 0.5; k = queue[k].parent }
      const cost = queue[i].n + danger(p) + pathDanger
      if (!best || cost < best.cost) best = { i, cost }
      continue // через берег дальше не ищем
    }
    if (best && queue[i].n > best.cost) break
    const over = bot.blockAt(p.offset(0, 2, 0))
    const next = [...sides.map(d => p.plus(d)), p.offset(0, 1, 0), p.offset(0, -1, 0)]
    if (passable(over)) next.push(...sides.map(d => p.plus(d).offset(0, 1, 0)))
    for (const q of next) {
      if (Math.max(Math.abs(q.x - start.x), Math.abs(q.z - start.z)) > radius || q.y - start.y > rise || start.y - q.y > drop) continue
      if (seen.has(key(q))) continue
      const f = bot.blockAt(q); const h = bot.blockAt(q.offset(0, 1, 0)); const g = bot.blockAt(q.offset(0, -1, 0))
      if (!passable(f) || !passable(h)) continue
      if (!water(f) && !water(h) && !(g && g.boundingBox === 'block')) continue
      seen.add(key(q))
      queue.push({ p: q, parent: i, n: queue[i].n + 1 })
    }
  }
  if (!best) return null
  const path = []
  let k = best.i
  while (queue[k].parent >= 0) { path.unshift(queue[k].p); k = queue[k].parent }
  return { target: queue[best.i].p, path, cost: Math.round(best.cost) }
}

// Берег дальше 24 бл. (океан: cl-ag/cl-ah 14.10 — «берега в 16 бл. не вижу» за 0 с, круги по воде, утопленники добили):
// ближайшая суша над уровнем воды — то, что видно с поверхности, — в загруженных чанках, кольцами от тела.
function farShore (bot, { maxRadius = 64 }: any = {}) {
  const water = (require('.././movement') as typeof import('.././movement')).waterCell
  const me = bot.entity.position.floored()
  let top = me.y
  while (top - me.y < 16 && water(bot.blockAt(new Vec3(me.x, top + 1, me.z)))) top++
  const open = b => !!b && b.boundingBox === 'empty' && !water(b) && !/lava|fire/.test(b.name)
  const stand = (x, z) => {
    const at = bot.blockAt(new Vec3(x, top, z))
    if (!at || water(at)) return null
    for (let y = top + 3; y >= top; y--) {
      const floor = bot.blockAt(new Vec3(x, y - 1, z))
      if (floor && floor.boundingBox === 'block' && !water(floor) && !/magma|cactus/.test(floor.name) &&
        open(bot.blockAt(new Vec3(x, y, z))) && open(bot.blockAt(new Vec3(x, y + 1, z)))) return new Vec3(x, y, z)
    }
    return null
  }
  for (let r = 2; r <= maxRadius; r++) {
    let best = null
    for (let dx = -r; dx <= r; dx++) {
      for (const dz of Math.abs(dx) === r ? Array.from({ length: 2 * r + 1 }, (_, i) => i - r) : [-r, r]) {
        const p = stand(me.x + dx, me.z + dz)
        const d = p ? Math.hypot(dx, dz) : Infinity
        if (p && (!best || d < best.d)) best = { p, d }
      }
    }
    if (best) return best.p
  }
  return null
}

async function toShore (session, ctl, { timeoutMs = 15000, step = () => {} }: any = {}) {
  const bot = session.bot
  const flee: typeof import('.././flee') = require('.././flee')
  const t0 = gameClock.now()
  const set = (k, v) => { try { bot.setControlState(k, v) } catch {} }
  const stop = () => { for (const k of ['forward', 'back', 'left', 'right', 'jump', 'sprint']) set(k, false) }
  const dry = () => !inWater(bot) && bot.entity.onGround
  try { bot.pathfinder.setGoal(null) } catch {}
  let route = null
  let planAt = 0
  let target = null
  let far = null
  let rememberedDistance = null
  let limit = timeoutMs
  try {
    while (!ctl.aborted && gameClock.now() - t0 < limit && (bot.health ?? 0) > 0 && !dry()) {
      // Retain the existing threat-aware shore route while breath is full.
      if (process.env.ND_WATER_ESCAPE_BUDGET !== '0' && ((require('../movement') as typeof import('../movement')).airTicks(bot) < 270 || bot.entity._ndPoseHeight === .6)) {
        const swim = await escapeWater(bot, ctl, { timeoutMs: Math.max(0, limit - (gameClock.now() - t0)), visibleOnly: true, radius: 16 })
        target = swim.target ? new Vec3(swim.target.x, swim.target.y, swim.target.z) : null
        if (!swim.ok) return { ...swim, seconds: (gameClock.now() - t0) / 1000 }
        break
      }
      // К дальнему берегу — пересчёт реже и только ближним поиском: в открытой воде он обходит тысячи клеток.
      if (!route || gameClock.now() - planAt > (route.far ? 2000 : 600)) {
        const foes = flee.hostilesAround(bot, 20).filter(h => refugeFoe(bot, h.e, session)).map(h => h.e.position)
        // Ближнего берега нет — шире и выше (затопленная лесенка: сухие ступени выше 6 бл.; pool1 02.10 слот 16 — «берега в
        // 16 бл. не вижу» за 0.1 с, утопленник добил).
        route = shoreRoute(bot, { foes }) || (far ? null : shoreRoute(bot, { foes, radius: 24, rise: 14, drop: 8 }))
        planAt = gameClock.now()
        if (!route) {
          // Дальше 24 бл. — плыть по поверхности к ближайшей видимой суше; время — по расстоянию (~1.9 бл/с вплавь со спринтом).
          if (!far) {
            far = farShore(bot)
            if (!far && bot._ndLastDryGround) {
              far = (require('../movement/water') as typeof import('../movement/water')).rememberedSurfaceLand(bot)
              if (far) rememberedDistance = Math.hypot(far.x + .5 - bot.entity.position.x, far.z + .5 - bot.entity.position.z)
            }
            if (!far) { step('берега в 64 бл. не вижу'); break }
            const d = Math.hypot(far.x + 0.5 - bot.entity.position.x, far.z + 0.5 - bot.entity.position.z)
            if (rememberedDistance === null) limit = Math.max(limit, Math.min(60000, (gameClock.now() - t0) + d / 1.5 * 1000 + 4000))
            target = far
            step(`${rememberedDistance === null ? 'берег далеко' : 'возвращаюсь на сушу, где стоял'}: плыву к ${far.x},${far.y},${far.z} (${Math.round(d)} бл.)`)
          }
          route = { target: far, path: [], far: true }
        } else if (!target || !target.equals(route.target)) { target = route.target; step(`к берегу ${target.x},${target.y},${target.z} (${route.path.length} кл.)`) }
      }
      const me = bot.entity.position
      // Ближайшая точка пути, до которой ещё не доплыли.
      let next = route.path.find(c => Math.hypot(c.x + 0.5 - me.x, c.z + 0.5 - me.z) > 0.7) || route.target
      const dx = next.x + 0.5 - me.x
      const dz = next.z + 0.5 - me.z
      await bot.look(Math.atan2(-dx, -dz), next.y + 0.5 > me.y + 0.3 ? 0.3 : 0, true).catch(() => {})
      set('forward', true)
      set('sprint', (bot.food ?? 20) > 6)
      // Прыжок — в воде и на ступень; на суше без него: тело с зажатым прыжком скачет, onGround почти не бывает, и «на суше»
      // не засчитывалось — шло вглубь берега до конца времени (ферма 14.10: вышел за 11 с, отход кончился на 25-й с).
      set('jump', inWater(bot) || next.y > me.y + 0.5)
      await sleep(80)
    }
  } finally { stop() }
  const ok = dry()
  if (ok) {
    // Ещё несколько шагов прочь от воды: утопленник на берегу бьёт из воды, трезубец — по прямой.
    // W32 (w31-l3-fullrun slot-2@19.6m): под землёй (водопад в пещере/ущелье, y<55 или нет открытого неба)
    // НЕ спринтовать вслепую прочь от воды с узкого уступа в 42-блочную пропасть! На поверхности — проверять reach=1.8.
    try {
      const me = bot.entity.position
      const feetNow = me.floored()
      const undergroundShore = feetNow.y < 55 || (typeof openSkyOver === 'function' && !openSkyOver(bot, feetNow))
      if (!undergroundShore) {
        let wx = 0; let wz = 0; let n = 0
        for (let dx = -4; dx <= 4; dx++) for (let dz = -4; dz <= 4; dz++) {
          for (const dy of [-1, 0]) {
            const b = bot.blockAt(me.offset(dx, dy, dz))
            if (b && b.name === 'water') { wx += dx; wz += dz; n++ }
          }
        }
        if (n) {
          const yaw = Math.atan2(wx / n, wz / n) // прочь от середины воды
          const until = gameClock.now() + 900
          await bot.look(yaw, 0, true).catch(() => {})
          const { stepSafe, keyDir }: typeof import('.././moves') = require('.././moves')
          while (gameClock.now() < until && !ctl.aborted && (bot.health ?? 0) > 0) {
            const f = keyDir(bot, 'forward')
            const safeNear = stepSafe(bot, f)
            if (!safeNear) { stop(); break }
            const safeSprint = stepSafe(bot, f, { reach: 1.8 })
            set('forward', true)
            set('sprint', safeSprint && (bot.food ?? 20) > 6)
            const ahead = bot.blockAt(bot.entity.position.offset(f.x * 0.8, 0, f.z * 0.8).floored())
            set('jump', safeSprint && !!(ahead && ahead.boundingBox === 'block'))
            await sleep(50)
          }
          stop()
          await (require('.././fortify') as typeof import('.././fortify')).landed(bot, 600)
        }
      }
    } catch {} finally { stop() }
  }
  const shoreProgress = far && rememberedDistance !== null &&
    rememberedDistance - Math.hypot(far.x + .5 - bot.entity.position.x, far.z + .5 - bot.entity.position.z) > 2
  return { ok, shoreProgress: !!shoreProgress, seconds: Math.round((gameClock.now() - t0) / 100) / 10, target: target ? xyz(target) : null }
}

module.exports = { desertHolePlan, ledgeBoxPlan, ledgePathClear, placeEdgeFooting, emergencyCoverWall, hasQuickLosCorner, CLOSE_ARCHERS, CLOSE_HOGLIN, closeHoglinPillar, TUNNEL_MELEE, BLAST_RESISTANT_FILLER, blastResistantFiller, isCorridorAhead, isOnFire, isOnHotFloor, stepOffHotFloor, findNearbyWater, standCellOf, pillarPlan, standTop, grounded, refugeFoe, refugeLook, nicheOn, neHole, chooseRefuge, buildMsOf, outrun, lookLine, REFUGE_FOOD_BAD, hasFood, healStep, holdMouth, holdOut, planksFromLogs, takeNiche, takeBox, stepTo, SIT_CAP_MS, outsideDanger, openSkyOver, sitTight, waitClear, leaveBox, shoreRoute, toShore, farShore }
export {
  desertHolePlan, ledgeBoxPlan, ledgePathClear, placeEdgeFooting, emergencyCoverWall, hasQuickLosCorner, CLOSE_ARCHERS, CLOSE_HOGLIN, closeHoglinPillar, TUNNEL_MELEE, BLAST_RESISTANT_FILLER, blastResistantFiller, isCorridorAhead, isOnFire, isOnHotFloor, stepOffHotFloor, findNearbyWater, standCellOf, pillarPlan, standTop, grounded, refugeFoe, refugeLook, nicheOn, neHole, chooseRefuge, buildMsOf, outrun, lookLine,
  REFUGE_FOOD_BAD, hasFood, healStep, holdMouth, holdOut, planksFromLogs, takeNiche, takeBox, stepTo, SIT_CAP_MS,
  outsideDanger, openSkyOver, sitTight, waitClear, leaveBox, shoreRoute, toShore, farShore
}

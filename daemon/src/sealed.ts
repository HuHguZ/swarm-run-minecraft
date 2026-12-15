'use strict'
const gameClock: typeof import('./game-clock') = require('./game-clock')
// Закрытый штрек: путь к цели сквозь твёрдое, при котором ни одна наша клетка
// не касается гранью чужого воздуха, лавы или огня. Так бастион копают без
// брутов, злых пиглинов и лавы: злые не дойдут (пути нет), арбалетчик не видит
// (луча нет), лава не течёт (её соседей не вскрываем). Вход из открытого мира —
// первый ход в толщу, клетки за спиной сразу засыпаются (sealBehind).
//
// Планировщик — чистая функция над cls(x,y,z) (класс клетки) и dig(x,y,z)
// (секунды копки): его гоняют на срезе мира без игры (scratch sealed-test.js).
//
// Модель тела: ноги f и голова f+1. Ходы (d — одна из 4 сторон):
//   flat  f → f+d        копать f+d+1, f+d          пол f+d−1
//   up    f → f+d+1      копать f+2, f+d+2, f+d+1   пол f+d (ступень)
//   down  f → f+d−1      копать f+d+1, f+d, f+d−1   пол f+d−2
//   vdown f → f−1        копать f−1                 пол f−2
//   vup   f → f+1        копать f+2, прыжок и блок под себя (столб)
// Копать клетку c можно, если каждый её сосед по грани — твёрдый, или наш
// (штрек, клетки хода, клетки прошлого хода), а не воздух/лава/огонь/неполный
// блок (плита, забор, цепь — через них бьют и видят). Над c — не гравий.

const { Vec3 }: typeof import('vec3') = require('vec3')

const AIR = 0; const SOLID = 1; const FLUID = 2; const HARD = 3; const GUARD = 4; const FALL = 5; const PARTIAL = 6; const HOT = 7; const UNKNOWN = 8
const CLS_NAMES = ['air', 'solid', 'fluid', 'hard', 'guard', 'fall', 'partial', 'hot', 'unknown']
const FACES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]]

const GUARDED = /^(gold_block|gilded_blackstone|chest|trapped_chest|barrel|ender_chest|raw_gold_block|gold_ore|deepslate_gold_ore|nether_gold_ore|[a-z_]*shulker_box|[a-z_]*copper_chest[a-z_]*)$/
const FLUIDS = /^(lava|water|bubble_column|fire|soul_fire|campfire|soul_campfire|powder_snow|sweet_berry_bush|cactus|wither_rose|pointed_dripstone|nether_portal|end_portal|end_gateway)$/
const HARDS = /^(bedrock|obsidian|crying_obsidian|ancient_debris|respawn_anchor|barrier|spawner|trial_spawner|vault|cobweb|end_portal_frame|reinforced_deepslate|lodestone|enchanting_table|ender_chest|beacon|conduit|structure_block|jigsaw|command_block)$/
const FALLS = /^(gravel|sand|red_sand|suspicious_sand|suspicious_gravel|[a-z_]*concrete_powder|anvil|chipped_anvil|damaged_anvil|dragon_egg|scaffolding)$/

const key = (x, y, z) => `${x},${y},${z}`
const keyV = v => `${v.x},${v.y},${v.z}`

// Класс по блоку mineflayer (prismarine-block): форма коллизии решает «неполный».
function classOf (b) {
  if (!b) return UNKNOWN
  const n = b.name
  if (FLUIDS.test(n) || /lava|water/.test(n)) return FLUID
  if (b.boundingBox === 'empty') return AIR
  if (GUARDED.test(n)) return GUARD
  if (HARDS.test(n)) return HARD
  if (FALLS.test(n)) return FALL
  if (n === 'magma_block') return HOT
  const sh = b.shapes
  if (Array.isArray(sh) && sh.length) {
    let x0 = 1; let z0 = 1; let x1 = 0; let z1 = 0; let y1 = 0
    for (const s of sh) { x0 = Math.min(x0, s[0]); z0 = Math.min(z0, s[2]); x1 = Math.max(x1, s[3]); y1 = Math.max(y1, s[4]); z1 = Math.max(z1, s[5]) }
    // Плита, ковёр, слой снега — низко; забор, стена, цепь, решётка, фонарь — не на всю клетку.
    if (y1 < 0.75 || x0 > 0.01 || z0 > 0.01 || x1 < 0.99 || z1 < 0.99) return PARTIAL
  }
  return SOLID
}

// Секунды копки лучшей киркой рюкзака (грубо: игра — hardness × 1.5 / скорость;
// не кирочное — рукой или лопатой, дольше).
const PICK_SPEED = { wooden_pickaxe: 2, golden_pickaxe: 12, stone_pickaxe: 4, iron_pickaxe: 6, diamond_pickaxe: 8, netherite_pickaxe: 9 }
function digSecondsOf (b, pickSpeed = 4) {
  if (!b) return 99
  const h = b.hardness ?? 1.5
  if (h < 0) return 99
  if (h === 0) return 0.05
  const pick = /mineable\/pickaxe/.test(b.material || '') || /blackstone|basalt|netherrack|brick|quartz|ore|magma|obsidian|stone/.test(b.name)
  return pick ? Math.max(0.05, h * 1.5 / pickSpeed) : Math.max(0.1, h * 1.5 / 1.5)
}

// A failed plug is a routing obstacle, not a claim that the air became rock.
// Check before own-air and cached template predictions can admit this cut again.
function openingClass (state, x, y, z) {
  if (process.env.ND_SEALED_OPENING_MEMORY !== '1') return undefined
  const k = key(x, y, z)
  return state?.openings?.has(k) ? UNKNOWN : state?.openingFacts?.get(k)
}

// Классификатор живого мира с кешем по клетке (одно планирование — один кеш).
function worldView (bot, state: any = null) {
  const cache = new Map()
  const bestPick = () => {
    let s = 1
    for (const it of bot.inventory.items()) if (PICK_SPEED[it.name] && PICK_SPEED[it.name] > s) s = PICK_SPEED[it.name]
    return s
  }
  const speed = bestPick()
  const get = (x, y, z) => {
    const k = key(x, y, z)
    let v = cache.get(k)
    if (v) return v
    const b = bot.blockAt(new Vec3(x, y, z), false)
    v = { c: classOf(b), s: b ? digSecondsOf(b, speed) : 99, name: b ? b.name : '?' }
    cache.set(k, v)
    return v
  }
  return {
    cls: (x, y, z) => openingClass(state, x, y, z) ?? get(x, y, z).c,
    dig: (x, y, z) => get(x, y, z).s,
    name: (x, y, z) => get(x, y, z).name,
    forget: () => cache.clear()
  }
}

// ------------------------------------------------------------------ планировщик
//
// o.cls, o.dig — мир; o.own — Set ключей наших клеток (штрек); o.starts —
// [{x,y,z,g}] откуда (своя клетка или клетки «куда дойду ногами»); o.goal(x,y,z)
// — стоя здесь, цель взята; o.h(x,y,z) — оценка до цели; o.breachOk(k) —
// клетку k можно вскрыть к чужому воздуху (яма бартера: голова под ртом ямы);
// o.dig ok — o.targets: Set ключей охраняемых клеток, которые копать можно;
// o.box — {x0,x1,y0,y1,z0,z1}; o.maxNodes; o.vup — столбом вверх можно.
function moveList (f, allowVup) {
  const out = []
  const { x, y, z } = f
  for (const [dx, dz] of DIRS) {
    out.push({ kind: 'flat', to: { x: x + dx, y, z: z + dz }, clear: [[x + dx, y + 1, z + dz], [x + dx, y, z + dz]], floor: [x + dx, y - 1, z + dz], cost: 1 })
    out.push({ kind: 'up', to: { x: x + dx, y: y + 1, z: z + dz }, clear: [[x, y + 2, z], [x + dx, y + 2, z + dz], [x + dx, y + 1, z + dz]], floor: [x + dx, y, z + dz], cost: 1.3 })
    out.push({ kind: 'down', to: { x: x + dx, y: y - 1, z: z + dz }, clear: [[x + dx, y + 1, z + dz], [x + dx, y, z + dz], [x + dx, y - 1, z + dz]], floor: [x + dx, y - 2, z + dz], cost: 1.2 })
  }
  out.push({ kind: 'vdown', to: { x, y: y - 1, z }, clear: [[x, y - 1, z]], floor: [x, y - 2, z], cost: 1.2 })
  if (allowVup) out.push({ kind: 'vup', to: { x, y: y + 1, z }, clear: [[x, y + 2, z]], floor: null, cost: 3 })
  return out
}

class Heap {
  declare a: any

  constructor () { this.a = [] }
  push (n) { const a = this.a; a.push(n); let i = a.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (a[p].f <= a[i].f) break; [a[p], a[i]] = [a[i], a[p]]; i = p } }
  pop () {
    const a = this.a; const top = a[0]; const last = a.pop()
    if (a.length) { a[0] = last; let i = 0; for (;;) { const l = 2 * i + 1; const r = l + 1; let m = i; if (l < a.length && a[l].f < a[m].f) m = l; if (r < a.length && a[r].f < a[m].f) m = r; if (m === i) break; [a[m], a[i]] = [a[i], a[m]]; i = m } }
    return top
  }

  get size () { return this.a.length }
}

async function plan (o) {
  const { cls: rawCls, dig: rawDig, own = new Set(), starts, goal, h, box, maxNodes = 60000, maxMs = 250, targets = new Set(), breachOk = () => false, digW = 4, openOk = new Set(), breachCost = 0 } = o
  // W163 (w162-l3 s1@40..48м: hoglin_stable узнан в chestsOnly, но SL.plan 100% рвался по timedOut за 250мс!):
  // 1) кэшируем cls/dig на время одного вызова plan(), убирая сотни повторных сканов 14 кусков templateView на клетку;
  // 2) реальная цена шага копки 4.2..10.3 (netherrack..blackstone), поэтому W=3 вырождался в 3D-Дейкстру на дистанции >18 бл.;
  //    W=6 (ND_BAST2_PLAN_W перекрывает) ведёт A* прямо к цели за 10–25 мс вместо 250 мс таймаута!
  const clsCache = new Map<string, number>()
  const cls = (x: number, y: number, z: number) => {
    const k = key(x, y, z)
    let v = clsCache.get(k)
    if (v === undefined) { v = rawCls(x, y, z); clsCache.set(k, v) }
    return v
  }
  const digCache = new Map<string, number>()
  const dig = (x: number, y: number, z: number) => {
    const k = key(x, y, z)
    let v = digCache.get(k)
    if (v === undefined) { v = rawDig(x, y, z); digCache.set(k, v) }
    return v
  }
  const inBox = (x, y, z) => x >= box.x0 && x <= box.x1 && y >= box.y0 && y <= box.y1 && z >= box.z0 && z <= box.z1
  const W = Math.max(1, Number(process.env.ND_BAST2_PLAN_W) || 6)
  // A reached goal stays available while a different one may offer a lower cost per unit.
  // On budget exhaustion keep the best complete route, including its original physical cost.
  const priority = (x, y, z, g) => o.objective ? o.objective.estimate(x, y, z, g, W) : g + W * h(x, y, z)
  let winner = null, winningPrice = Infinity
  const tStart = Date.now()
  const open = new Heap()
  const best = new Map()
  let nodes = 0
  let timedOut = false
  const why: Record<string, number> = { fluid: 0, foreign: 0, hard: 0, floor: 0, box: 0, gravel: 0 }
  for (const s of starts) {
    const k = key(s.x, s.y, s.z)
    const n = { x: s.x, y: s.y, z: s.z, g: s.g || 0, f: priority(s.x, s.y, s.z, s.g || 0), parent: null, move: null, clear: [], k, start: true }
    if (best.has(k) && best.get(k) <= n.g) continue
    best.set(k, n.g)
    open.push(n)
  }
  while (open.size && nodes < maxNodes) {
    const cur = open.pop()
    if (cur.f >= winningPrice && winner) break
    if (best.get(cur.k) < cur.g) continue
    nodes++
    if (nodes % 500 === 0) {
      if (maxMs > 0 && Date.now() - tStart >= maxMs) { timedOut = true; why.timeout = (why.timeout || 0) + 1; break }
      await new Promise<any>(r => setImmediate(r))
    }
    if (goal(cur.x, cur.y, cur.z, cur)) {
      const price = o.objective ? o.objective.atGoal(cur.x, cur.y, cur.z, cur.g) : cur.g
      if (price < winningPrice) { winner = cur; winningPrice = price }
      if (!o.objective || winningPrice <= cur.f) break
    }
    const mine = new Set([key(cur.x, cur.y, cur.z), key(cur.x, cur.y + 1, cur.z), ...cur.clear])
    for (const mv of moveList(cur, !!o.vup)) {
      if (o.vdown === false && mv.kind === 'vdown') continue
      const t = mv.to
      if (!inBox(t.x, t.y, t.z)) { why.box++; continue }
      const tk = key(t.x, t.y, t.z)
      const clearK = mv.clear.map(c => key(c[0], c[1], c[2]))
      const ours = k => own.has(k) || mine.has(k) || clearK.includes(k)
      let cost = mv.cost
      let bad = false
      for (let i = 0; i < mv.clear.length && !bad; i++) {
        const [cx, cy, cz] = mv.clear[i]
        const ck = clearK[i]
        const c = cls(cx, cy, cz)
        if (c === AIR) {
          if (!own.has(ck) && !mine.has(ck) && !openOk.has(ck)) { bad = true; why.foreign++ }
          continue
        }
        if (c === FLUID || c === HARD || c === UNKNOWN) { bad = true; why.hard++; continue }
        if (c === GUARD && !targets.has(ck)) { bad = true; why.hard++; continue }
        if (own.has(ck)) continue
        // Копаем c: соседи по грани.
        for (const [fx, fy, fz] of FACES) {
          const nx = cx + fx; const ny = cy + fy; const nz = cz + fz
          const nk = key(nx, ny, nz)
          const nc = cls(nx, ny, nz)
          // Своя клетка могла залиться лавой — «своя» не прячет жидкость (ревью Codex 30.09).
          if (nc === FLUID) { bad = true; why.fluid++; break }
          if (ours(nk)) continue
          if (nc === UNKNOWN) { bad = true; why.fluid++; break }
          if ((nc === AIR || nc === PARTIAL) && !breachOk(ck, nk)) { bad = true; why.foreign++; break }
          // Вскрытие разрешено, но дорого (штрек по Аду: меньше пробоев — меньше встреч с хоглинами).
          if (nc === AIR || nc === PARTIAL) cost += breachCost
          if (nc === FALL && fy === 1) { bad = true; why.gravel++; break }
        }
        if (bad) break
        cost += digW * dig(cx, cy, cz)
      }
      if (bad) continue
      if (mv.floor) {
        const [fx, fy, fz] = mv.floor
        const fc = cls(fx, fy, fz)
        // Гравий/песок — не пол: после копки соседа FallingBlock падает через 2 тика (ревью Codex 30.09).
        if (!(fc === SOLID || fc === HARD || fc === GUARD) || ours(key(fx, fy, fz))) { why.floor++; continue }
      }
      const g = cur.g + cost
      if (best.has(tk) && best.get(tk) <= g) continue
      best.set(tk, g)
      open.push({ x: t.x, y: t.y, z: t.z, g, f: priority(t.x, t.y, t.z, g), parent: cur, move: mv, clear: clearK, k: tk })
    }
  }
  if (winner) {
    const cur = winner
    const path = []
    for (let n = cur; n && n.move; n = n.parent) path.push({ kind: n.move.kind, to: { x: n.x, y: n.y, z: n.z }, clear: n.move.clear.map(c => ({ x: c[0], y: c[1], z: c[2] })), floor: n.move.floor ? { x: n.move.floor[0], y: n.move.floor[1], z: n.move.floor[2] } : null })
    path.reverse()
    let s = cur; while (s.parent) s = s.parent
    return { ok: true, path, cost: cur.g, nodes, start: { x: s.x, y: s.y, z: s.z }, why }
  }
  return { ok: false, ...(timedOut ? { timedOut: true } : {}), nodes, why }
}

// Стоя в f, цель t взята: t касается гранью клетки ног или головы, или над головой,
// или под ногами (если под t твёрдое — тело упадёт на клетку ниже).
function adjacentGoal (t, cls) {
  return (x, y, z) => {
    const d = Math.abs(x - t.x) + Math.abs(z - t.z)
    if (d === 1 && (t.y === y || t.y === y + 1)) return true
    if (d === 0 && t.y === y + 2) return true
    if (d === 0 && t.y === y - 1) { const c = cls(t.x, t.y - 1, t.z); return c === SOLID || c === HARD || c === GUARD }
    return false
  }
}
const manhattan = t => (x, y, z) => Math.max(0, Math.abs(x - t.x) + Math.abs(y - t.y) + Math.abs(z - t.z) - 2)

// Куда дойду ногами (старты штрека): шаг в 4 стороны с подъёмом на 1 и спуском
// до 3 (спрыгнуть можно, забраться назад — нет: walkable.js спуск больше 1 не
// берёт, и с кроны гриба над двором «входа нет», ферма 29.09 sealed-3).
function reachCells (view, from, { radius = 24, maxNodes = 4000 }: any = {}) {
  const c = view.cls
  const pass = (x, y, z) => c(x, y, z) === AIR
  const stand = (x, y, z) => { const f = c(x, y - 1, z); return (f === SOLID || f === HARD || f === GUARD) && pass(x, y, z) && pass(x, y + 1, z) }
  const s = { x: Math.floor(from.x), y: Math.floor(from.y), z: Math.floor(from.z) }
  const seen = new Map([[key(s.x, s.y, s.z), 0]])
  const out = [{ ...s, d: 0 }]
  for (let i = 0; i < out.length && out.length < maxNodes; i++) {
    const p = out[i]
    for (const [dx, dz] of DIRS) {
      const nx = p.x + dx; const nz = p.z + dz
      if ((nx - s.x) ** 2 + (nz - s.z) ** 2 > radius * radius) continue
      const tries = []
      if (pass(p.x, p.y + 2, p.z)) tries.push(p.y + 1)
      tries.push(p.y)
      if (pass(nx, p.y, nz) && pass(nx, p.y + 1, nz)) for (let k = 1; k <= 3; k++) { if (!pass(nx, p.y - k, nz)) break; tries.push(p.y - k) }
      for (const ny of tries) {
        if (ny < p.y && !(pass(nx, p.y, nz) && pass(nx, p.y + 1, nz))) continue
        if (!stand(nx, ny, nz)) continue
        const k = key(nx, ny, nz)
        if (seen.has(k)) continue
        seen.set(k, p.d + 1)
        out.push({ x: nx, y: ny, z: nz, d: p.d + 1 })
      }
    }
  }
  return out
}

// ------------------------------------------------------------------ исполнение
//
// S — состояние штрека на весь вызов: own (Set ключей наших клеток), exposed
// (карман связан с чужим воздухом), счётчики. Путь исполняется ход за ходом,
// каждый ход сперва сверяется с живым миром (лава могла натечь, моб встать);
// не сошлось — отказ, вызывающий перепланирует.
const sleep = ms => new Promise<any>(r => gameClock.setTimeout(r, ms))
const vec = c => new Vec3(c.x, c.y, c.z)
const liveCls = (bot, v) => classOf(bot.blockAt(v, false))
// Клетка ног: на песке душ, грязи, грядке (высота 0.875–0.94) ноги на y−0.125 — floored() дал бы клетку пола
// (слот 26 02.10: «не шагнул up … пол soul_sand»). Как nether.sameCell; только на земле — в прыжке floored() верен.
const feetCell = bot => { const p = bot.entity.position; const f = p.floored(); return (bot.entity.onGround && p.y - f.y >= 0.8) ? f.offset(0, 1, 0) : f }
const bodyCells = bot => { const f = feetCell(bot); return [f, f.offset(0, 1, 0)] }
const FILL = ['netherrack', 'blackstone', 'basalt', 'polished_basalt', 'smooth_basalt', 'polished_blackstone_bricks', 'cracked_polished_blackstone_bricks', 'polished_blackstone', 'cobblestone', 'cobbled_deepslate', 'stone', 'dirt', 'soul_soil', 'end_stone']
function fillerName (bot) {
  const items = bot.inventory.items()
  for (const n of FILL) if (items.some(i => i.name === n)) return n
  return null
}
function fillerCount (bot) { return bot.inventory.items().filter(i => FILL.includes(i.name)).reduce((n, i) => n + i.count, 0) }

// Карман тела: обход по нашим клеткам от клеток тела; пробой — наша клетка
// (или клетка тела), чей сосед по грани — чужой воздух, неполный блок, жидкость.
// Воздух вокруг тела (связный с клетками тела, не дальше r по каждой оси, не больше max клеток): для старта
// из «чужого» кармана — тело стоит в пустотах, которых нет в своих (main 30.09, 104,35,141 у стены бастиона:
// «яма: пути нет, nodes 1, foreign 14» — ни одного хода). Эти клетки можно пройти (openOk) и вскрыть к ним.
function localAir (bot, r = 3, max = 48) {
  const out = new Set()
  const q = []
  const c0 = feetCell(bot)
  for (const v of bodyCells(bot)) { out.add(keyV(v)); q.push(v) }
  for (let i = 0; i < q.length && out.size < max; i++) {
    for (const [dx, dy, dz] of FACES) {
      const n = q[i].offset(dx, dy, dz)
      const nk = keyV(n)
      if (out.has(nk) || Math.abs(n.x - c0.x) > r || Math.abs(n.y - c0.y) > r || Math.abs(n.z - c0.z) > r) continue
      if (liveCls(bot, n) !== AIR) continue
      out.add(nk); q.push(n)
      if (out.size >= max) break
    }
  }
  // Карман не замкнут (обход упёрся в предел) — это открытое, а не карман: не разрешать (ревью Codex 30.09).
  if (out.size >= max) return null
  // Злые рядом — не выходить из клетки тела и в карман.
  const foe = (Object.values(bot.entities || {}) as any[]).some((e : any) => e && e.position && /^(piglin_brute|hoglin|zoglin|magma_cube)$/.test(e.name || '') && e.position.distanceTo(bot.entity.position) < 10)
  return foe ? null : out
}

function exposure (bot, own) {
  const seen = new Set()
  const q = []
  for (const v of bodyCells(bot)) { seen.add(keyV(v)); q.push(v) }
  const breaches = []
  for (let i = 0; i < q.length && i < 4000; i++) {
    const v = q[i]
    for (const [dx, dy, dz] of FACES) {
      const n = v.offset(dx, dy, dz)
      const nk = keyV(n)
      if (seen.has(nk)) continue
      const c = liveCls(bot, n)
      if (own.has(nk)) {
        if (c === AIR) { seen.add(nk); q.push(n); continue }
        if (c !== FLUID && c !== PARTIAL) { own.delete(nk); continue }
      }
      if (c === AIR || c === PARTIAL || c === FLUID || c === UNKNOWN) breaches.push({ at: keyV(v), open: nk, c: CLS_NAMES[c] })
    }
  }
  return breaches
}

const LOW_PICK_RE = /^(stone|wooden|golden)_pickaxe$/
async function equipFor (bot, b) {
  const items: typeof import('./items') = require('./items')
  const needsIron = /^(gold_block|raw_gold_block|gold_ore|deepslate_gold_ore|diamond_ore|deepslate_diamond_ore|emerald_ore|redstone_ore|obsidian|crying_obsidian|ancient_debris|respawn_anchor)$/.test(b.name)
  const isPickBlock = /pickaxe/.test(b.material || '') || /blackstone|basalt|netherrack|brick|stone|magma/.test(b.name || '')
  if (!needsIron && isPickBlock) {
    const low = bot.inventory.items().find(i => i.name === 'stone_pickaxe') ||
      bot.inventory.items().find(i => LOW_PICK_RE.test(i.name))
    if (low) { if (!bot.heldItem || bot.heldItem.type !== low.type) await bot.equip(low, 'hand'); return low }
    // W22: если активен фильтр инструментов (резерв единственной железной кирки под золото) и он запрещает её на этот блок —
    // НЕ вызывать items.equipBestTool в обход фильтра!
    if (bot._ndToolFilter) {
      const allowed = bot.inventory.items().find(i => /_pickaxe$/.test(i.name) && bot._ndToolFilter(i, b))
      if (allowed) { if (!bot.heldItem || bot.heldItem.type !== allowed.type) await bot.equip(allowed, 'hand'); return allowed }
      if (bot.heldItem?.maxDurability) {
        const safe = bot.inventory.items().find(i => !i.maxDurability)
        if (safe) await bot.equip(safe, 'hand')
        else try { await bot.unequip('hand') } catch {}
      }
      return null
    }
  }
  return items.equipBestTool(bot, b)
}

// face (Vec3 нормали) — копать через эту грань: mineflayer смотрит в её центр и шлёт её в block_dig; aim — точка на
// этой грани, в которую смотреть вместо центра (центр может быть закрыт соседним блоком, pick.faceAim). Без face —
// прежнее 'auto' (взгляд в центр блока, в пакете грань «верх»), даже если блок виден только сбоку.
// W161: честная память блоков, выкопанных самим ботом (чтобы entry-route не принимал свой штрек за «воздух шаблона» бастиона).
function recordDugCell (bot: any, v: { x: number; y: number; z: number } | null | undefined): void {
  if (!bot || !v || !Number.isFinite(v.x) || !Number.isFinite(v.y) || !Number.isFinite(v.z)) return
  if (!bot._ndDugCells || bot._ndDugCellsWorld !== bot.world) {
    bot._ndDugCells = new Set<string>()
    bot._ndDugCellsWorld = bot.world
  }
  if (bot._ndDugCells.size > 4000) bot._ndDugCells.clear()
  bot._ndDugCells.add(`${Math.floor(v.x)},${Math.floor(v.y)},${Math.floor(v.z)}`)
}
async function digCell (bot, v, { allowGuard = false, interrupted = () => false, onReceipt, face = null, aim = null }: any = {}) {
  const b = bot.blockAt(v)
  if (!b) return 'unloaded'
  const c = classOf(b)
  if (c === AIR) return 'air'
  if (c === FLUID) return 'fluid'
  if (c === HARD || c === UNKNOWN) return 'hard:' + b.name
  if (c === GUARD && !allowGuard && b.name !== 'nether_gold_ore') return 'guard:' + b.name
  if (c === GUARD && typeof b.canHarvest === 'function' && !b.canHarvest(null) &&
    !bot.inventory.items().some(item => b.canHarvest(item.type))) return 'tool:' + b.name
  const diagnostic: Record<string, unknown> = { block: b.name, position: { x: v.x, y: v.y, z: v.z }, hardness: b.hardness }
  const receipt = bot.version === '1.21.11' && bot._client
    ? (require('./environments/dig-receipt') as typeof import('./environments/dig-receipt')).watchDigReceipt(bot, v, interrupted) : null
  const confirm = async () => {
    const started = gameClock.now(); const wallStarted = gameClock.wall.monotonic()
    const result = await receipt.settle()
    onReceipt?.({ result, gameMs: Math.max(0, gameClock.now() - started), wallMs: Math.max(0, gameClock.wall.monotonic() - wallStarted), ...receipt.timing(), dig: diagnostic })
    return result
  }
  try {
  try { await equipFor(bot, b) } catch {}
  // W22: если твёрдый камень (blackstone/basalt/stone, hardness >= 1.0) остался без разрешённой кирки (последняя железная в резерве
  // под золото) — не бить его рукой 7.5–15с до server timeout, а сразу вернуть 'no-pick'.
  const isHardPickBlock = (b.hardness ?? 0) >= 1.0 && (/pickaxe/.test(b.material || '') || /blackstone|basalt|brick|stone/.test(b.name || ''))
  if (isHardPickBlock && bot._ndToolFilter && (!bot.heldItem || !/_pickaxe$/.test(bot.heldItem.name))) {
    return 'no-pick:' + b.name
  }
  diagnostic.hand = bot.heldItem?.name ?? null
  diagnostic.grounded = bot.entity.onGround
  try { diagnostic.expectedTicks = bot.digTime(b) / 50 } catch {}
  diagnostic.startedClock = gameClock.snapshot()
  let ms = 4000
  // Срок — по самому медленному: рукой (обёртка bot.dig выбирает инструмент заново — фильтр штрека может
  // отнять железную: ревью Codex 30.09, рукой 2000 мс против срока 1360 мс по железной).
  try {
    let t = bot.digTime(b)
    try { t = Math.max(t, b.digTime(null, false, false, !bot.entity.onGround, [], bot.entity.effects || {})) } catch {}
    ms = Math.min(15000, 1200 + t * 1.6)
  } catch {}
  try {
    // aim: единственный взгляд внутри bot.dig (digging.js: lookAt(центр грани) → block_dig с гранью face) — в точку aim.
    const raw = bot.lookAt
    if (face && aim) bot.lookAt = (_p, force) => { bot.lookAt = raw; return raw.call(bot, aim, force) }
    try {
      await Promise.race([face ? bot.dig(b, true, face) : bot.dig(b, true), sleep(ms).then(() => { throw new Error('долго') })])
    } finally { bot.lookAt = raw }
  } catch (e) {
    diagnostic.error = e.message
    diagnostic.finishedClock = gameClock.snapshot()
    try { bot.stopDigging() } catch {}
    // W31 (w30-l25-ne-run s4): не маскировать BASTION_SEARCH_SUPPLY через receipt.settle() как 'failed:server timeout' —
    // вернуть 'no-pick:<block>' сразу, чтобы sgGuard пометил supplyNeeded и корректно пополнил каменные кирки.
    if (/BASTION_SEARCH_SUPPLY/.test(String(e?.message || ''))) return 'no-pick:' + b.name
    // W31 (w30-l25-ne-run s4 копка 44,70,26: failed:server timeout): если первый dig без явной грани сорвался,
    // а блок всё ещё твёрдый и видна конкретная грань через pick.faceAim — 1 быстрый повтор по видимой грани.
    const still0 = bot.blockAt(v)
    if (!face && !interrupted() && still0 && classOf(still0) !== AIR && bot.entity) {
      try {
        const pickMod: typeof import('./pick') = require('./pick')
        const eye = pickMod.eyeOf(bot)
        const faces = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]
          .map(([fx, fy, fz]) => new Vec3(fx, fy, fz))
          .sort((a, b2) => (b2.x * (eye.x - (v.x + 0.5)) + b2.y * (eye.y - (v.y + 0.5)) + b2.z * (eye.z - (v.z + 0.5))) -
            (a.x * (eye.x - (v.x + 0.5)) + a.y * (eye.y - (v.y + 0.5)) + a.z * (eye.z - (v.z + 0.5))))
        let hitFace = null, hitAim = null
        for (const fVec of faces) {
          const pt = pickMod.faceAim(bot, v, fVec, { range: 5 })
          if (pt) { hitFace = fVec; hitAim = pt; break }
        }
        if (hitFace && hitAim) {
          const raw2 = bot.lookAt
          bot.lookAt = (_p, force) => { bot.lookAt = raw2; return raw2.call(bot, hitAim, force) }
          try {
            await Promise.race([bot.dig(still0, true, hitFace), sleep(Math.min(ms, 6000)).then(() => { throw new Error('долго') })])
            const afterRetry = bot.blockAt(v)
            if (!afterRetry || classOf(afterRetry) === AIR) { recordDugCell(bot, v); return 'ok' }
          } catch {} finally { bot.lookAt = raw2; try { bot.stopDigging() } catch {} }
        }
      } catch {}
    }
    if (receipt) {
      const confirmed = await confirm()
      if (confirmed === 'confirmed') { recordDugCell(bot, v); return 'ok' }
      return 'failed:server ' + confirmed
    }
    const now0 = bot.blockAt(v)
    if (now0 && classOf(now0) === AIR) { recordDugCell(bot, v); return 'ok' }
    return 'failed:' + e.message
  }
  diagnostic.finishedClock = gameClock.snapshot()
  if (receipt) {
    const confirmed = await confirm()
    if (confirmed === 'confirmed') { recordDugCell(bot, v); return 'ok' }
    return 'left:server ' + confirmed
  }
  const now = bot.blockAt(v)
  if (now && classOf(now) === AIR) { recordDugCell(bot, v); return 'ok' }
  return 'left:' + (now ? now.name : '?')
  } finally { receipt?.close() }
}

async function fillCell (bot, v, ctl = null) {
  if (ctl?.aborted) return false
  const { placeBlockAt }: typeof import('./build') = require('./build')
  const b = bot.blockAt(v)
  if (b && classOf(b) !== AIR && classOf(b) !== PARTIAL &&
      !(process.env.ND_SEALED_FLUID_GUARD === '1' && classOf(b) === FLUID)) return true
  const item = fillerName(bot)
  if (!item) return false
  try {
    const r = await placeBlockAt(bot, v, { item, timeoutMs: 1500, honest: true, ctl })
    return !!(r && r.ok) && (process.env.ND_SEALED_FLUID_GUARD !== '1' || liveCls(bot, v) !== FLUID)
  } catch { return false }
}

async function stepMove (bot, ctl, mv, canMove = null) {
  if (ctl.waitReflex) await ctl.waitReflex()
  if (canMove && !canMove()) return false
  const to = vec(mv.to)
  const at = () => feetCell(bot)
  if (mv.kind === 'vdown') {
    for (let i = 0; i < 12 && !(at().equals(to) && bot.entity.onGround); i++) await sleep(50)
    // Тело не по центру клетки (рамка 0.6 лежит и на соседнем блоке) — в яму 1×1 не падает (chain6-10 30.09:
    // «не шагнул vdown», тело на 105.75,…,139.30): подвинуть к центру короткими шажками. Без приседа: присед
    // не даёт рамке сойти с опоры (prismarine-physics, как ванилла) — тело так и висло на краю (chain6: 3,67,2).
    if (!at().equals(to)) {
      const cx = to.x + 0.5; const cz = to.z + 0.5
      try {
        for (let i = 0; i < 30 && !at().equals(to) && !ctl.aborted; i++) {
          if (ctl.waitReflex) await ctl.waitReflex()
      const p = bot.entity.position
          if (Math.hypot(cx - p.x, cz - p.z) < 0.1 || !bot.entity.onGround) { await sleep(50); continue }
          await bot.look(Math.atan2(-(cx - p.x), -(cz - p.z)), 0, true).catch(() => {})
          bot.setControlState('sneak', false)
          bot.setControlState('forward', true)
          await sleep(40)
          bot.setControlState('forward', false)
          await sleep(60)
        }
      } finally { bot.setControlState('forward', false); bot.setControlState('sneak', false) }
      for (let i = 0; i < 20 && !(at().equals(to) && bot.entity.onGround); i++) await sleep(50)
    }
    return at().equals(to)
  }
  if (mv.kind === 'vup') {
    const { towerUp }: typeof import('./build') = require('./build')
    const item = fillerName(bot)
    if (!item) return false
    try { await towerUp(bot, ctl, 1, { item, maxDigMs: 1500 }) } catch {}
    await sleep(150)
    return at().equals(to)
  }
  const t0 = (require('./reflex-lock') as typeof import('./reflex-lock')).clock(bot._ndReflexSession)
  try {
    while ((require('./reflex-lock') as typeof import('./reflex-lock')).clock(bot._ndReflexSession) - t0 < 3000 && !ctl.aborted) {
      if (canMove && !canMove()) return false
      if (at().equals(to) && bot.entity.onGround) break
      if (ctl.waitReflex) await ctl.waitReflex()
      const p = bot.entity.position
      await bot.lookAt(new Vec3(to.x + 0.5, p.y + 1.6, to.z + 0.5), true)
      bot.setControlState('forward', true)
      bot.setControlState('jump', mv.kind === 'up')
      await sleep(50)
    }
  } finally { bot.setControlState('forward', false); bot.setControlState('jump', false) }
  await sleep(120)
  // Не дошёл (зацепился за край; ферма 29.09: «я 74.49,29.00,106.69», клетки впереди пусты) —
  // шаг назад и снова вперёд с прыжком.
  if (canMove && !canMove()) return false
  if (!at().equals(to) && !ctl.aborted) {
    try {
      bot.setControlState('back', true); await sleep(180); bot.setControlState('back', false)
      const t1 = (require('./reflex-lock') as typeof import('./reflex-lock')).clock(bot._ndReflexSession)
      while ((require('./reflex-lock') as typeof import('./reflex-lock')).clock(bot._ndReflexSession) - t1 < 1600 && !(at().equals(to) && bot.entity.onGround)) {
        if (canMove && !canMove()) return false
        if (ctl.waitReflex) await ctl.waitReflex()
      const p = bot.entity.position
        await bot.lookAt(new Vec3(to.x + 0.5, p.y + 1.6, to.z + 0.5), true)
        bot.setControlState('forward', true)
        bot.setControlState('jump', true)
        await sleep(50)
      }
    } finally { bot.setControlState('forward', false); bot.setControlState('jump', false); bot.setControlState('back', false) }
    await sleep(200)
  }
  return at().equals(to)
}

// Попутное золото: руда золота Ада и золотой блок у клетки тела (видно — мы
// рядом), если их вскрытие не откроет штрек чужому воздуху и лаве.
async function bonusGold (bot, S, ctl = { aborted: false }) {
  let got = 0
  for (const v of bodyCells(bot)) {
    for (const [dx, dy, dz] of FACES) {
      const n = v.offset(dx, dy, dz)
      const nk = keyV(n)
      if (S.own.has(nk)) continue
      const b = bot.blockAt(n)
      if (!b || !/^(nether_gold_ore|gold_block|raw_gold_block)$/.test(b.name)) continue
      let safe = true
      for (const [ex, ey, ez] of FACES) {
        const m = n.offset(ex, ey, ez)
        const mk = keyV(m)
        if (S.own.has(mk) || bodyCells(bot).some(q => q.equals(m))) continue
        const c = liveCls(bot, m)
        if (c === AIR || c === PARTIAL || c === FLUID || c === UNKNOWN || (c === FALL && ey === 1)) { safe = false; break }
      }
      if (!safe) continue
      const r = await digCell(bot, n, { allowGuard: true, interrupted: () => ctl.aborted })
      if (r === 'ok') { S.own.add(nk); got++; if (b.name === 'nether_gold_ore') S.ores++; else S.bonusBlocks++; S.lastBreak = gameClock.now() }
    }
  }
  if (got) await sleep(250)
  return got
}

// ND_SEALED_FLUID_GUARD=1: шаблон разрешил копку, но за снятым блоком может оказаться
// другой мир. Сверка после КАЖДОГО блока и во время шага — только с видимыми клетками.
// Сразу закрываем последнюю свою грань, прежде чем следующий блок/ноги откроют проём шире.
function freshOpening (bot, clear, S) {
  const eyes: typeof import('./perception/eyes') = require('./perception/eyes')
  const body = new Set(bodyCells(bot).map(keyV))
  const moving = new Set(clear.map(keyV))
  for (const c of clear) {
    if (!S.own.has(keyV(c))) continue
    for (const [dx, dy, dz] of FACES) {
      const p = vec(c).offset(dx, dy, dz)
      if (!eyes.seesNow(bot, p)) continue
      const nk = keyV(p), cls = classOf(bot.blockAt(p, false))
      const fluid = cls === FLUID
      if (!fluid && (!(cls === AIR || cls === PARTIAL) || S.own.has(nk) || body.has(nk) || moving.has(nk) || S.openOk?.has(nk) || S.breachOk?.(keyV(c), nk))) continue
      // Сохранить именно увиденное: после закладки луча уже не будет, но память
      // открывшегося воздуха/лавы должна остановить повтор того же плана.
      if (process.env.ND_SEALED_OPENING_MEMORY === '1') {
        // This class was just ray-observed. Do not ask the bounded template
        // reader to rediscover it, and never retain the mutable live Block.
        ;(S.openingFacts || (S.openingFacts = new Map())).set(nk, cls)
      }
      S.view?.forget?.()
      S.view?.cls?.(p.x, p.y, p.z)
      return { cut: vec(c), at: nk, why: fluid ? 'жидкость' : 'новый проём' }
    }
  }
  return null
}

// Исполнить путь плана. S: { own, exposed, deadline, targets:Set, breachOk(k,nk),
// onThreat(), dug, moves, fills, ores, bonusBlocks }.
async function execute (session, ctl, path, S) {
  const bot = session.bot
  for (let i = 0; i < path.length; i++) {
    if (ctl.waitReflex) await ctl.waitReflex()
    const mv = path[i]
    let opening = null
    const canMove = process.env.ND_SEALED_FLUID_GUARD === '1' || process.env.ND_SEALED_OPENING_MEMORY === '1'
      ? () => !(opening ||= freshOpening(bot, mv.clear, S)) : null
    const closeOpening = async () => {
      if (ctl.aborted) return { ok: false, why: 'прервано до закладки', done: i }
      let sealed = await fillCell(bot, opening.cut, ctl)
      if (process.env.ND_SEALED_OPENING_MEMORY === '1') {
        const eyes: typeof import('./perception/eyes') = require('./perception/eyes')
        const cutKey = keyV(opening.cut)
        // A positive placement receipt alone cannot certify a closed passage.
        sealed = !!sealed && eyes.seesNow(bot, opening.cut) && [SOLID, HARD, GUARD, HOT].includes(liveCls(bot, opening.cut))
        const blocked = S.openings || (S.openings = new Set())
        if (sealed) blocked.delete(cutKey)
        else blocked.add(cutKey)
      }
      if (sealed) {
        S.own.delete(keyV(opening.cut)); S.fills++
        ;(S.filled || (S.filled = new Set())).add(keyV(opening.cut))
      }
      S.view?.forget?.()
      S.exposed = true
      return { ok: false, why: `${opening.why} после вскрытия у ${opening.at}; закладка ${sealed ? 'да' : 'нет'}`, done: i }
    }
    if (ctl.aborted) return { ok: false, why: 'прервано', done: i }
    if (gameClock.now() > S.deadline) return { ok: false, why: 'время', done: i }
    for (const q of bodyCells(bot)) { const b = bot.blockAt(q); if (b && /lava|fire/.test(b.name)) return { ok: false, why: 'огонь или лава в клетке тела', done: i } }
    // Страж ближнего боя (ne-guard, 03.10): удар/брут вплотную — ответ сразу (яма на 2 вниз, столб, бой), а не после
    // шага: VR23-2/VR26-2/VR31-3 — пиглин бил 5 раз за 5 с посреди хода штрека/ямы, тело шло дальше. По умолчанию вкл. (03.10, замер B0→B2→B4), ND_GUARD=0 — выкл.
    if (process.env.ND_GUARD !== '0' && !S.noGuard && (require('./worlds') as typeof import('./worlds')).worldOf(bot) === 'the_nether') {
      const G: typeof import('./ne-guard') = require('./ne-guard')
      const h = G.hot(bot)
      if (h) {
        const rr = await G.react(session, ctl, { force: h, onOwn: cells => { for (const k of cells) S.own.add(k) } })
        if (rr.cancelled || ctl.aborted || session.bot !== bot) return { ok: false, why: 'прервано', done: i }
        if (rr.acted !== false) {
          S.exposed = exposure(bot, S.own).length > 0
          S.guards = (S.guards || 0) + 1
          return { ok: false, why: `удар: ${h.why} → ${rr.how || '-'}`, done: i, guard: rr.how || null }
        }
      }
    }
    if ((bot.health ?? 20) < 7) return { ok: false, why: `хп ${Math.round(bot.health)}`, done: i }
    const body = bodyCells(bot).map(keyV)
    const moveK = mv.clear.map(keyV)
    // S.honest (вслепую, координатор 14.10): сверка — только с видимым; скрытая клетка — как в шаблоне плана (S.view, bastion
    // template-view), а не настоящий блок за стеной. Вид пересчитывается на каждом ходе: вскрытое копкой видно.
    if (S.honest && S.view && S.view.forget) S.view.forget()
    const live = p => S.honest && S.view ? S.view.cls(p.x, p.y, p.z) : liveCls(bot, p)
    // Сверка с живым миром.
    for (const c of mv.clear) {
      const v = vec(c)
      const k = keyV(c)
      const b = bot.blockAt(v, false)
      const cc = openingClass(S, v.x, v.y, v.z) ?? (S.honest && S.view ? S.view.cls(v.x, v.y, v.z) : classOf(b))
      if (cc === FLUID || cc === HARD || cc === UNKNOWN) return { ok: false, why: `${b ? b.name : '?'} на пути ${k}`, done: i }
      if (cc === AIR) { if (!S.own.has(k) && !body.includes(k) && !(S.openOk && S.openOk.has(k))) return { ok: false, why: `чужой воздух ${k}`, done: i }; continue }
      for (const [dx, dy, dz] of FACES) {
        const n = v.offset(dx, dy, dz)
        const nk = keyV(n)
        const nc = live(n)
        if (nc === FLUID) return { ok: false, why: `жидкость у ${k}`, done: i }
        if (S.own.has(nk) || body.includes(nk) || moveK.includes(nk)) continue
        if (nc === UNKNOWN) return { ok: false, why: `жидкость у ${k}`, done: i }
        if ((nc === AIR || nc === PARTIAL) && !(S.breachOk && S.breachOk(k, nk))) return { ok: false, why: `вскрою чужой воздух ${nk}`, done: i }
        if (nc === FALL && dy === 1) return { ok: false, why: `над ${k} гравий/песок`, done: i }
      }
    }
    // Пол хода — по живому миру и до копки (для vdown после копки тело уже падает).
    // W19-1: если в S.honest клетка пола до копки пуста (воздух), пробуем заложить её на месте,
    // а при отказе — запоминаем в S.badFloors / S.openingFacts, чтобы следующий план A* обошёл эту клетку (w18-l2-bastion s1).
    if (mv.floor) {
      const fv = vec(mv.floor)
      const fk = keyV(mv.floor)
      let fc = live(fv)
      if (S.honest && fc === AIR && !S.own.has(fk) && fillerCount(bot) >= 2 && !ctl.aborted) {
        let placedPre = await fillCell(bot, fv)
        // W168 (w167-l3 s1@34..37м): если клетка пола висит над 1-блочным карманом (нет опоры снизу),
        // пробуем поставить 1 подпорку под fv и повторить укладку пола.
        if (!placedPre && fillerCount(bot) >= 3 && !ctl.aborted) {
          const under = fv.offset(0, -1, 0)
          if (live(under) === AIR && await fillCell(bot, under)) {
            S.fills = (S.fills || 0) + 1
            ;(S.filled || (S.filled = new Set())).add(keyV(under))
            S.view?.forget?.()
            placedPre = await fillCell(bot, fv)
          }
        }
        if (placedPre) {
          S.fills = (S.fills || 0) + 1
          ;(S.filled || (S.filled = new Set())).add(fk)
          S.view?.forget?.()
          fc = classOf(bot.blockAt(fv, false))
        }
      }
      if (!(fc === SOLID || fc === HARD || fc === GUARD) || S.own.has(fk)) {
        if (S.honest && !(fc === SOLID || fc === HARD || fc === GUARD)) {
          ;(S.badFloors || (S.badFloors = new Set())).add(fk)
          if (process.env.ND_SEALED_OPENING_MEMORY === '1') {
            ;(S.openingFacts || (S.openingFacts = new Map())).set(fk, fc === FLUID ? FLUID : AIR)
          }
        }
        return { ok: false, why: `пол хода ${fk} ненадёжен`, done: i }
      }
    }
    if (mv.kind === 'vup' && !fillerName(bot)) return { ok: false, why: 'нечем строить столб', done: i }
    for (const c of mv.clear) {
      const k = keyV(c)
      const b0 = bot.blockAt(vec(c))
      const r = await digCell(bot, vec(c), { allowGuard: S.targets && S.targets.has(k), interrupted: () => ctl.aborted })
      if (r !== 'ok' && r !== 'air') return { ok: false, why: `копка ${k}: ${r}`, done: i }
      if (r === 'ok') {
        S.dug++
        if (b0 && b0.name === 'gold_block') { S.goldPassed = (S.goldPassed || 0) + 1; S.lastBreak = gameClock.now() }
        if (b0 && b0.name === 'nether_gold_ore') { S.ores++; S.lastBreak = gameClock.now() }
      }
      S.own.add(k)
      if (S.honest) S.view?.forget?.()
      if (canMove && !canMove()) return await closeOpening()
    }
    if (S.honest && mv.floor) {
      const fv = vec(mv.floor)
      const fk = keyV(mv.floor)
      let fc = live(fv)
      // W17-1b: если после копки в S.honest под шагом открылся воздух (карман/разрушенный кирпич бастиона) —
      // укладываем опорный блок пола на месте, а не бросаем весь штрек (wave15-goal с2: 4× «пол хода ненадёжен», 0 золота).
      if (fc === AIR && fillerCount(bot) >= 2 && !ctl.aborted) {
        let placedFloor = await fillCell(bot, fv)
        if (!placedFloor && fillerCount(bot) >= 3 && !ctl.aborted) {
          const under = fv.offset(0, -1, 0)
          if (live(under) === AIR && await fillCell(bot, under)) {
            S.fills = (S.fills || 0) + 1
            ;(S.filled || (S.filled = new Set())).add(keyV(under))
            S.view?.forget?.()
            placedFloor = await fillCell(bot, fv)
          }
        }
        if (placedFloor) {
          S.fills = (S.fills || 0) + 1
          S.own.delete(fk)
          ;(S.filled || (S.filled = new Set())).add(fk)
          S.view?.forget?.()
          fc = classOf(bot.blockAt(fv, false))
        }
      }
      if (!(fc === SOLID || fc === HARD || fc === GUARD)) {
        // Запомнить ненадёжную опору, чтобы следующий план A* обошёл эту клетку, а не повторял её.
        ;(S.badFloors || (S.badFloors = new Set())).add(fk)
        if (process.env.ND_SEALED_OPENING_MEMORY === '1') {
          ;(S.openingFacts || (S.openingFacts = new Map())).set(fk, fc === FLUID ? FLUID : AIR)
        }
        return { ok: false, why: `после копки пол хода ${fk} ненадёжен`, done: i }
      }
    }
    const before = bodyCells(bot)
    const ok = await stepMove(bot, ctl, mv, canMove)
    if (opening) return await closeOpening()
    for (const v of bodyCells(bot)) S.own.add(keyV(v))
    if (!ok) {
      const p = bot.entity.position
      const cells = mv.clear.map(c => { const bb = bot.blockAt(vec(c)); return bb ? bb.name : '?' }).join('/')
      const fl = mv.floor ? (bot.blockAt(vec(mv.floor)) || {}).name : '-'
      return { ok: false, why: `не шагнул ${mv.kind} в ${keyV(mv.to)} (я ${p.x.toFixed(2)},${p.y.toFixed(2)},${p.z.toFixed(2)} земля ${bot.entity.onGround} клетки ${cells} пол ${fl})`, at: keyV(feetCell(bot)), done: i }
    }
    S.moves++
    if (!S.noBonus) { try { await bonusGold(bot, S, ctl) } catch {} }
    // Новый пробой после закрытого участка тоже засыпать (раньше S.exposed=false больше не пересчитывался:
    // ревью Codex 30.09 — пробой есть, fills 0).
    const exp0 = S.exposed ? null : exposure(bot, S.own)
    if (S.exposed || exp0.length > 0) {
      if (exp0 ? exp0.length : exposure(bot, S.own).length) {
        const now = bodyCells(bot).map(keyV)
        for (const v of before) {
          if (now.includes(keyV(v))) continue
          if (await fillCell(bot, v)) { S.own.delete(keyV(v)); S.fills++; (S.filled || (S.filled = new Set())).add(keyV(v)) }
        }
      }
      S.exposed = exposure(bot, S.own).length > 0
      if (S.exposed && S.onThreat) { try { await S.onThreat() } catch {} }
    }
  }
  return { ok: true, done: path.length }
}

module.exports = { localAir, bodyCells, FILL_NAMES: FILL, reachCells, AIR, SOLID, FLUID, HARD, GUARD, FALL, PARTIAL, HOT, UNKNOWN, CLS_NAMES, FACES, classOf, digSecondsOf, openingClass, worldView, plan, adjacentGoal, manhattan, key, keyV, exposure, digCell, fillCell, stepMove, bonusGold, execute, fillerName, fillerCount }
export {
  localAir, bodyCells, FILL as FILL_NAMES, reachCells, AIR, SOLID, FLUID, HARD, GUARD, FALL, PARTIAL, HOT,
  UNKNOWN, CLS_NAMES, FACES, classOf, digSecondsOf, openingClass, worldView, plan, adjacentGoal, manhattan, key, keyV, exposure,
  digCell, fillCell, stepMove, bonusGold, execute, fillerName, fillerCount
}

import { amount, type Position, type WorldState } from '../core/world-state'
import { TunnelSurvey } from './tunnel-survey'

export const DEEP_LAVA_Y = -54 // FluidStatus(-54).at(y) is lava only for y < -54 (1.21.11).
const VIEW_SECONDS = 60
export const CAST_SECONDS = 120
/** Одна цена подхода для разведки, ночной работы и графа. За просто
 * замеченной лавой остаётся поиск источника (один шаг ScoutLava). */
export function poolApproachSeconds(from: Position | null, at: Position | null, source: boolean, hunger = 20): number {
  const verify = source ? 0 : VIEW_SECONDS
  if (!from || !at) return verify
  const walk = Math.hypot(at.x - from.x, at.z - from.z) / 2.5 * (hunger <= 6 ? 1.3 : 1)
  return walk + Math.abs((at.y ?? from.y) - from.y) * 2 + verify
}

/** A route ETA, not a guarantee of a cave. Mining times are dry, unenchanted 1.21.11 ticks.
 * shortcut: one 32-block search and the existing 120s cast prior need kit-scene calibration. */
export function deepLavaPrice(s: WorldState) {
  const y = s.position?.y ?? 64, depth = Math.max(0, y - DEEP_LAVA_Y)
  const stone = Math.min(depth, Math.max(0, y)), slate = depth - stone
  // conserveTool uses stone for bulk rock even when an iron pick is also carried.
  const iron = amount(s, 'iron_pick') > 0 && !s.inventory.stone_pickaxe
  // ND_OW_DEEP_SHAFT=1: колодец 1×1 (блок на уровень, шаг вниз — падение), а не лестница (3 блока и шаг по диагонали на уровень).
  const shaft = typeof process !== 'undefined' && process.env.ND_OW_DEEP_SHAFT === '1'
  const dig = (shaft ? 1 : 3) * (stone * (iron ? .4 : .6) + slate * (iron ? .75 : 1.15))
  const walk = shaft ? depth * .25 : depth * Math.SQRT2 / 2.5
  const search = 32 * (2 * (iron ? .75 : 1.15) + 1 / 2.5)
  // Same measured 4.05 swings/level as items.SWINGS_PER_LEVEL; 64 for the search.
  const swings = Math.ceil(depth * (shaft ? 1.35 : 4.05) + 64) // колодец — блок на уровень (4.05 — три блока ступени)
  const left = s.facts.deep_lava_pick_swings
  const available = left?.status === 'known' ? Math.max(0, Number(left.value) || 0) : 0
  const replacements = Math.ceil(Math.max(0, swings - available) / 131)
  const planks = Object.entries(s.inventory).reduce((n, [k, v]) => n + (/_planks$/.test(k) ? v : /_(log|wood|stem|hyphae)$/.test(k) ? 4 * v : 0), 0)
  const needed = 2 * Math.ceil(Math.max(0, 2 * replacements - (s.inventory.stick || 0)) / 4) + (s.inventory.crafting_table ? 0 : 4)
  // Reuse AcquireWood/CraftPortalKit priors for missing supplies; never a material ban.
  const supplies = replacements * 20 + (needed > planks ? 90 : 0)
  // W6-4b: underground aquifer water is substantially costlier/riskier than abundant surface GetWater (40s).
  // Pricing empty-bucket underground water at 40s made A* dig down dry from y=64 (11x in Slot 4, 20 min lost!).
  const water = amount(s, 'water') > 0 ? 0 : (y >= 40 ? 180 : 120)
  return { y: DEEP_LAVA_Y, depth, dig, walk, search, supplies, swings, water, seconds: dig + walk + search + supplies + water + CAST_SECONDS }
}
/** Laplace prior: zero finds in n completed empty searches => p=1/(n+2).
 * Only local receipts count; elapsed time, seed and hidden terrain do not. */
export function lavaSearchSeconds(s: WorldState): number {
  const f = s.facts.lava_empty_searches
  const empty = f?.status === 'known' ? Math.max(0, Number(f.value) || 0) : 0
  return VIEW_SECONDS * (empty + 2)
}

type Point = { x: number; y: number; z: number }
interface Reply { status?: string; code?: string; error?: string; detail?: any }
export interface DeepLavaPort {
  now(): number
  stopped(): boolean
  position(): Point | null
  portal(): boolean
  water(): boolean
  prepare(swings: number): Promise<void>
  act(method: string, params: Record<string, unknown>): Promise<Reply>
  cast(params: Record<string, unknown>): Promise<Reply>
  hear: boolean
  initialTurn?: number
  /** Shared with other Overworld searches in this campaign. */
  survey?: TunnelSurvey
}
// W169 (w168-l3-fullrun s1@65..150m): persist horizontal aquifer drift heading & failed zones across
// consecutive runDeepLava calls on a monotonically advancing game clock so restarting DeepLavaPortal
// after crafting a pickaxe never resets turn=0 ('north') and walks back through its own south tunnel!
let lastDeepMemo: { pos: Point; at: number; turn: number; triedZones: Point[]; straightRun?: number; dryBudgets?: number; noCastBudgets?: number } | null = null
let dryRelocRot = 0
export function resetDeepLavaMemory () { lastDeepMemo = null; dryRelocRot = 0 }
/** Bounded staircase from the kit site. Lava must be seen again before casting.
 * Sound selects a direction only; no hidden coordinates or fluid-hazard target. */
export async function runDeepLava(p: DeepLavaPort, budgetSeconds: number): Promise<string> {
  const deadline = p.now() + Math.max(1, budgetSeconds) * 1000
  const survey = p.survey ?? new TunnelSurvey()
  const dirs = ['north', 'east', 'south', 'west']
  const OPP: Record<string, string> = { north: 'south', south: 'north', east: 'west', west: 'east' }
  const startPos = p.position()
  const resumeMemo = p.initialTurn === undefined && !!lastDeepMemo && !!startPos &&
    startPos.y <= DEEP_LAVA_Y + 14 &&
    p.now() > lastDeepMemo.at && (p.now() - lastDeepMemo.at) < 600000 &&
    Math.hypot(startPos.x - lastDeepMemo.pos.x, startPos.z - lastDeepMemo.pos.z) <= 80
  let turn = Number.isInteger(p.initialTurn) ? (p.initialTurn as number) : (resumeMemo && lastDeepMemo ? lastDeepMemo.turn : 0)
  let blocked = 0, shaftStuck = false, shaftBypassCount = 0
  let nightRiskTurns = 0, nightRiskLit = false
  let hearOff = 0, lastHeardDir: string | null = null, heardAboveStreak = 0
  let waterSearchLegs = 0, straightRun = resumeMemo && lastDeepMemo ? (lastDeepMemo.straightRun || 0) : 0
  const prevDryBudgets = resumeMemo && lastDeepMemo ? (lastDeepMemo.dryBudgets || 0) : 0
  const prevNoCastBudgets = resumeMemo && lastDeepMemo ? (lastDeepMemo.noCastBudgets || 0) : 0
  let sawLavaOrSound = false, totalDriftMoved = 0
  let floorLavaLedge = false, surfaceWaterRelocates = 0, stepUpFails = 0
  let pickRefills = 0, oreSidesteps = 0
  const shaftOn = typeof process !== 'undefined' && process.env.ND_OW_DEEP_SHAFT === '1'
  const tried = new Set<string>()
  const triedZones: Point[] = resumeMemo && lastDeepMemo ? lastDeepMemo.triedZones.slice(-16) : []
  // W183 (w182-l3 s2@61..91m) + W194 (w193-l3 s4@80..150m 70m blind y=-54 drilling) + W205 (w204-l3 s2/s3/s4 112-115m):
  // carry straightRun, dryBudgets & noCastBudgets across budgets (surviving <=80 bl. LavaPoolPortal detours);
  // rotate 90 deg after >=32 bl. straight at budget end (or >=48 bl. mid-budget), and surface+relocate 96 bl.
  // after 3 consecutive dry budgets OR 4 total deep budgets without casting a portal (even if unreachable lava sounded)!
  const saveDeepMemo = (rotateOnBudget = false) => {
    const pos = p.position()
    if (pos && pos.y <= DEEP_LAVA_Y + 14) {
      const rotate = rotateOnBudget && straightRun >= 32
      const nextTurn = rotate ? (turn + 1) % 4 : turn % 4
      const nextStraight = rotate ? 0 : straightRun
      const nextDry = sawLavaOrSound ? 0 : (rotateOnBudget && totalDriftMoved >= 24 ? prevDryBudgets + 1 : prevDryBudgets)
      const nextNoCast = rotateOnBudget && totalDriftMoved >= 16 ? prevNoCastBudgets + 1 : prevNoCastBudgets
      lastDeepMemo = { pos: { ...pos }, at: p.now(), turn: nextTurn, triedZones: triedZones.slice(-16), straightRun: nextStraight, dryBudgets: nextDry, noCastBudgets: nextNoCast }
    }
  }
  const shoreAdjusts = new Map<string, number>()
  const isTriedLava = (pt: Point) => tried.has(JSON.stringify(pt)) ||
    triedZones.some(z => Math.hypot(z.x - pt.x, z.z - pt.z) <= 12 && Math.abs(z.y - pt.y) <= 6)
  const steppedUpAt = new Set<string>()
  const checkedViews = new Set<string>()
  const active = () => !p.stopped() && !p.portal() && p.now() < deadline
  const step = async (method: string, params: Record<string, unknown> = {}) => {
    if (!active()) return null
    const start = p.now()
    const left = Math.floor((deadline - start) / 1000)
    if (left < 1) return null
    const args = { ...params, timeoutSeconds: Math.min(Number(params.timeoutSeconds) || 60, left) }
    const at = method === 'tunnel' && p.position()
    const from = at && { ...at }
    const r = method === 'cast' ? await p.cast(args) : await p.act(method, args)
    if (from && !p.stopped()) survey.record(from, p.position(), String(params.direction), start)
    if (r?.status === 'interrupted') return null
    return r
  }
  // The bound also protects tests/invalid clocks; each genuine route leg pays game time.
  for (let leg = 0; leg < 64 && active(); leg++) {
    const o = await step('observe', { radius: 32 })
    if (!o || !active()) break
    if (!p.water()) {
      const at = p.position()
      const water = (Array.isArray(o.detail?.blocks) ? o.detail.blocks : []).some((b: any) => b?.name === 'water' && !b.remembered && at && b.nearest &&
        Math.hypot(b.nearest.x - at.x, b.nearest.y - at.y - 1.62, b.nearest.z - at.z) <= 4)
      if (water && !await step('bucket', { fluid: 'water', radius: 4, walk: false, timeoutSeconds: 20 })) break
    }
    if (p.water()) waterSearchLegs = 0
    const visibleWater = (Array.isArray(o.detail?.blocks) ? o.detail.blocks : []).find((b: any) => b?.name === 'water' && !b.remembered && b.nearest &&
      ['x', 'y', 'z'].every(k => Number.isFinite(b.nearest[k])))?.nearest as Point | undefined
    const lava = (Array.isArray(o.detail?.blocks) ? o.detail.blocks : []).find((b: any) => b?.name === 'lava' && !b.remembered && b.nearest &&
      ['x', 'y', 'z'].every(k => Number.isFinite(b.nearest[k])) && !isTriedLava(b.nearest))?.nearest as Point | undefined
    // W130/s5: прошли мимо бокового окна к лаве и потеряли её из виду. Возвращаемся только по
    // пройденному штреку. Для литья всё равно нужно увидеть лаву заново на следующем observe.
    const legStart = survey.takeLastLeg(p.position())
    if (!lava && legStart && p.water()) {
      const { from, start } = legStart
      const end = p.position()
      const spot = (Array.isArray(o.detail?.blocks) ? o.detail.blocks : []).find((b: any) => b?.name === 'lava' && b.remembered &&
        Number.isFinite(b.ago) && b.ago >= 0 && b.ago * 1000 <= p.now() - start && b.nearest &&
        ['x', 'y', 'z'].every(k => Number.isFinite(b.nearest[k])) && !isTriedLava(b.nearest))?.nearest as Point | undefined
      if (spot && end && from.y === end.y && (from.x === end.x || from.z === end.z)) {
        const axis = from.x === end.x ? 'z' : 'x'
        const view = { ...from, [axis]: spot[axis] }
        const side = Math.hypot(view.x - spot.x, view.y - spot.y, view.z - spot.z)
        const key = JSON.stringify(view)
        if ((view[axis] - from[axis]) * (view[axis] - end[axis]) < 0 && side > 0 && side <= 8 && !checkedViews.has(key)) {
          checkedViews.add(key)
          if (!await step('goto', { ...view, range: 1, walkOnly: true, descent: false, maxFallHp: 0, timeoutSeconds: 30 })) break
          continue
        }
      }
    }
    if (lava && p.water()) {
      sawLavaOrSound = true
      const key = JSON.stringify(lava), at = p.position()
      if (!at) return 'нет положения'
      if (Math.hypot(lava.x - at.x, lava.y - at.y, lava.z - at.z) > 8) {
        if (!await step('goto', { ...lava, y: lava.y + 1, range: 4, maxFallHp: 0, timeoutSeconds: 30 })) break
        const after = p.position()
        if (!after || Math.hypot(after.x - at.x, after.y - at.y, after.z - at.z) < 1) { tried.add(key); triedZones.push(lava) }
        continue // Reobserve LOS after approach, never cast from stale sight.
      }
      const r = await step('cast', { mode: 'cast', windows: true, maxDig: 80, radius: 12, timeoutSeconds: 240 })
      if (!r || !active()) break
      if (r.detail?.need) return `литью нужно ${JSON.stringify(r.detail.need)}`
      const castWhy = String(r.detail?.stopped || r.error || '')
      const zoneKey = `${Math.round(lava.x / 12)},${Math.round(lava.z / 12)}`
      const adj = shoreAdjusts.get(zoneKey) || 0
      // W159 (w158-l3-fullrun s4@+32m..+136m: 24x «места на берегу нет: с земли 9, всего 9» from a 1-wide
      // deepslate tunnel mouth at y=-53..-54 immediately blacklisted the entire 24x24 aquifer lava sea!):
      // on a deep aquifer (y <= -50), adjust shore up to 2x (step down from y=-53 to y=-54 or widen 4 bl.
      // perpendicular to the lava edge) before blacklisting the whole zone.
      const aquiferTightShore = lava.y <= DEEP_LAVA_Y + 4 && at.y <= DEEP_LAVA_Y + 4 &&
        /лавы в досягаемости|лава за породой|берег не твёрдый|не встал на берег/.test(castWhy)
      if (aquiferTightShore && adj < 2) {
        shoreAdjusts.set(zoneKey, adj + 1)
        const dxL = lava.x - at.x, dzL = lava.z - at.z
        const perp: [string, string] = Math.abs(dxL) >= Math.abs(dzL) ? ['north', 'south'] : ['east', 'west']
        if (adj === 0 && at.y > lava.y + 1.5) {
          floorLavaLedge = false
          await step('tunnel', { direction: 'down', length: 1, nightWork: true, timeoutSeconds: 20 })
        }
        const widenDir = perp[adj % 2]
        await step('tunnel', { direction: widenDir, length: 4, nightWork: true, torchEvery: 8, timeoutSeconds: 45 })
        blocked = 0
        straightRun = 0
        continue
      }
      tried.add(key) // A failed site needs new lava, not the same immediate cast again.
      if (/места на берегу нет|лава кончилась/.test(castWhy)) triedZones.push(lava)
      turn++
    }
    const posNow = p.position()
    if (!posNow || !active()) break
    // W6-4b: if called on/near the surface (y >= 45) with an empty bucket, try one surface scoop and return
    // cleanly to GetWater instead of digging 3 stairs down dry (which produced fake partial-progress cobble!).
    if (!p.water() && posNow.y >= 45) {
      await step('bucket', { fluid: 'water', radius: 32, timeoutSeconds: 20 })
      if (!active()) break
      if (!p.water()) return 'воды рядом нет — за водой поверху'
      waterSearchLegs = 0
    }
    // W5-1a: cap underground empty-bucket water hunting to 3 legs so we never ping-pong 122x underground
    // chasing heard water above us; return cleanly so GetWater fetches abundant surface water!
    if (!p.water() && waterSearchLegs >= 3) return 'воды под землёй нет — за водой наверх'
    let heard: any = null
    // W5-3a: while descending above y=-30 with water, listen only on leg 0 and every 3rd leg (~24 bl. depth)
    // instead of every single 8-block stair step; always suppress listen during hearOff cooldown.
    const shouldListen = p.hear && hearOff <= 0 && (leg === 0 || !p.water() || posNow.y <= -30 || leg % 3 === 0)
    if (hearOff > 0) hearOff--
    if (shouldListen) {
      const h = await step('portal', { mode: 'cast', listen: 16, ...(!p.water() ? { fluid: 'water' } : {}), timeoutSeconds: 20 })
      if (!h || !active()) break
      heard = h.detail?.heard?.[0] ?? null
      if (heard) {
        if (p.water()) sawLavaOrSound = true
        const flip = !!(lastHeardDir && OPP[lastHeardDir] === heard.dir)
        if (heard.above) heardAboveStreak++
        else heardAboveStreak = 0
        if (flip || heardAboveStreak >= 2) {
          // W5-1a: oscillating sound (south -> north -> east -> west under an overhead aquifer) — ignore for 3 legs.
          hearOff = 3
          heardAboveStreak = 0
          lastHeardDir = null
          heard = null
          turn++
        } else {
          lastHeardDir = dirs.includes(heard.dir) ? heard.dir : null
        }
      } else {
        heardAboveStreak = 0
        lastHeardDir = null
      }
    }
    const before = p.position()
    if (!before || !active()) break
    // W21 (w20-l2-ow slot-4): под ND_OW_DEEP_SHAFT с пустым ведром, когда рядом не видно и не слышно воды,
    // НЕ копать колодец в безводный слой -54 — сразу проба bucket и возврат в GetWater!
    if (shaftOn && !p.water() && !visibleWater && !heard && waterSearchLegs === 0 && p.hear) {
      await step('bucket', { fluid: 'water', radius: 32, timeoutSeconds: 20 })
      if (!active()) break
      if (!p.water()) return 'воды под землёй нет — за водой наверх'
      waterSearchLegs = 0
    }
    // W14-3: if we dropped below Y=-54 (e.g. y=-55, the exact aquifer lava sea level), step up 1 block back to
    // Y=-54 so horizontal drifts travel along the dry shore above the lava surface instead of hitting lava face-on!
    if (before.y < DEEP_LAVA_Y - 0.5 && stepUpFails < 2) {
      await p.prepare(32)
      if (!active()) break
      const up = await step('tunnel', { direction: 'up', length: Math.min(4, Math.ceil(DEEP_LAVA_Y - before.y)), nightWork: true, timeoutSeconds: 20 })
      if (!up || !active()) break
      const afterUp = p.position()
      if (afterUp && afterUp.y > before.y + 0.5) {
        stepUpFails = 0
        blocked = 0
        continue
      }
      stepUpFails++
    }
    if (floorLavaLedge && (before.y > DEEP_LAVA_Y + 4 || straightRun >= 24)) floorLavaLedge = false
    const targetY = floorLavaLedge ? DEEP_LAVA_Y + 1 : DEEP_LAVA_Y
    const down = before.y > targetY + .5 && !heard?.above
    const perLevel = shaftOn ? 1.5 : 4.05
    await p.prepare(Math.ceil(Math.max(0, before.y - DEEP_LAVA_Y) * perLevel + (shaftOn ? 80 : 64)))
    if (!active()) break
    // ND_OW_DEEP_SHAFT=1: вниз колодцем (чутьё лавы и воды под ногами и сбоку — стоп и место названо), колодец встал на месте —
    // обход штреком вбок или лесенкой, затем снова колодец. Лестница — 3.25 с на уровень, к −54 с y 63 это 6 мин.
    const shaftLeg = shaftOn && down && !shaftStuck && p.water()
    // W5-3a: at y=-54 (!down), dig long straight 24-block drifts (not 8-block squares!) to hit aquifer lava fast.
    const driftLen = heard ? (!p.water() ? 6 : 8) : 24
    const preferred = dirs[turn % 4]
    const direction = dirs.includes(heard?.dir) ? heard.dir : down ? preferred : survey.heading(before, preferred, driftLen)
    if (!down && !heard && direction !== preferred) { turn = dirs.indexOf(direction); straightRun = 0 }
    const r = shaftLeg ? await step('tunnel', { direction: 'down', length: Math.min(64, Math.ceil(before.y - DEEP_LAVA_Y)), nightWork: true, timeoutSeconds: 240 })
      : await step(down ? 'dig_down' : 'tunnel', down
      ? { mode: 'stairs', depth: Math.min(8, Math.ceil(before.y - DEEP_LAVA_Y)), direction, maxFallHp: 0, nightWork: true, torchEvery: 8, timeoutSeconds: 90 }
      : { direction, length: driftLen, nightWork: true, torchEvery: 8, timeoutSeconds: 90 })
    if (!r) break
    if (!p.water()) waterSearchLegs++
    const after = p.position()
    const movedDist = after ? Math.hypot(after.x - before.x, after.y - before.y, after.z - before.z) : 0
    const moved = movedDist >= 1
    const why = String(r.detail?.stopped || r.error || '')
    if (!active()) {
      const walkedEmptyFinal = !down && r.detail?.dug === 0 && (r.detail?.walked ?? 0) > 0
      if (!down && moved && !walkedEmptyFinal) { straightRun += movedDist; totalDriftMoved += movedDist }
      break
    }
    // W20 (w19-l2-ow s2/s3/s4): при остановке колодца на пещере/воде/застое («колодец не идёт»)/NIGHT_RISK
    // не повторять колодец в той же клетке и не сдавать DeepLavaPortal — сдвинуться на 6 бл. вбок и продолжить спуск!
    if (shaftLeg) {
      const shaftObs = /пустота|пещер|вода|колодец не идёт/.test(why)
      const shaftRisk = /NIGHT_RISK/.test(why)
      const shaftBlocked = !moved || shaftObs || shaftRisk || /лава/.test(why)
      shaftStuck = shaftBlocked
      if (moved && !shaftBlocked) { blocked = 0; continue }
      const origin = after || before
      // W205 (w204-l3/s3@84..86m): tunnel(down) NIGHT_RISK with moved=false used to skip lighting/sidestep
      // and abort DeepLavaPortal 5x in a row; light once & sidestep 4 bl. up to 2 times even when !moved!
      if (shaftRisk && (moved || nightRiskTurns < 2)) {
        if (!moved) nightRiskTurns++
        else blocked = 0
        if (!nightRiskLit || moved) {
          nightRiskLit = true
          await step('shelter', { mode: 'light', timeoutSeconds: 15 })
        }
        const side = await step('tunnel', { direction: dirs[turn % 4], length: 4, nightWork: true, torchEvery: 8, timeoutSeconds: 45 })
        if (!side || !active()) break
        const posSide = p.position()
        if (posSide && Math.hypot(posSide.x - origin.x, posSide.z - origin.z) >= 2) {
          shaftStuck = false
          blocked = 0
          turn++
          continue
        }
      }
      if (shaftObs && (moved || shaftBypassCount < 6)) {
        if (!moved) shaftBypassCount++
        else blocked = 0
        let bypassLit = false
        for (let s = 0; s < 4 && active(); s++) {
          const sideDir = dirs[(turn + s) % 4]
          const side = await step('tunnel', { direction: sideDir, length: 8, nightWork: true, torchEvery: 8, timeoutSeconds: 45 })
          if (!side || !active()) break
          const posSide = p.position()
          if (posSide && Math.hypot(posSide.x - origin.x, posSide.z - origin.z) >= 3) {
            shaftStuck = false
            blocked = 0
            turn = (turn + s + 1) % 4
            break
          }
          if (!bypassLit && /NIGHT_RISK/.test(String(side.detail?.stopped || side.error || ''))) {
            bypassLit = true
            await step('shelter', { mode: 'light', timeoutSeconds: 15 })
          }
        }
        if (!shaftStuck || moved) continue
      }
    } else if (moved) {
      shaftStuck = false
    }
    // W6-4b: if digging hit water while carrying an empty bucket, try opening a window & scooping it once.
    const wetHit = !p.water() ? /вода (?:у|на) (-?\d+),(-?\d+),(-?\d+)/.exec(why) : null
    if (wetHit) {
      await step('portal', { mode: 'cast', waterHint: { x: +wetHit[1], y: +wetHit[2], z: +wetHit[3] }, timeoutSeconds: 60 })
      if (!active()) break
      if (p.water()) { waterSearchLegs = 0; blocked = 0; continue }
    }
    // W11-2 (Slot 3 +36m): tunneling horizontally at y=-54 into ANY y=-55 deep aquifer lava sea stops 1 block
    // short ("в 1 впереди снизу"), leaving a solid wall that blocks honest LOS observe! Step up 1 block to y=-53
    // (above the y=-55 lava surface) and probe 4 blocks forward so observe sees the lava cavern directly — no xray coords!
    const curPos = after || before
    if (!down && p.water() && curPos.y <= DEEP_LAVA_Y + 0.5 && /лава (?:у|на) .*снизу/.test(why)) {
      const stepKey = `${Math.floor(curPos.x)},${Math.floor(curPos.z)}:${direction}`
      if (!steppedUpAt.has(stepKey)) {
        steppedUpAt.add(stepKey)
        const up = await step('tunnel', { direction: 'up', length: 1, nightWork: true, timeoutSeconds: 20 })
        if (!up || !active()) break
        floorLavaLedge = true
        const peek = await step('tunnel', { direction, length: 4, nightWork: true, torchEvery: 8, timeoutSeconds: 45 })
        if (!peek || !active()) break
        blocked = 0
        straightRun = 0
        continue
      }
    }
    // W23 (w22-l2-ow slot-1 +24m at y=-54): horizontal drift hitting a dark cave opening ("проход закрыт перед собой")
    // already sealed the opening; light once and rotate cardinal direction (up to 3 times) instead of aborting DeepLavaPortal!
    if (!down && /NIGHT_RISK/.test(why) && (moved || /проход закрыт/.test(why)) && nightRiskTurns < 3) {
      nightRiskTurns++
      if (!nightRiskLit) {
        nightRiskLit = true
        await step('shelter', { mode: 'light', timeoutSeconds: 15 })
        if (!active()) break
      }
      turn = (turn + 1) % 4
      straightRun = 0
      hearOff = Math.max(hearOff, 2)
      blocked = 0
      continue
    }
    if (!down && moved && !/NIGHT_RISK/.test(why)) { nightRiskTurns = 0; nightRiskLit = false }
    // Gold/redstone on a stair is a route obstruction, not a reason to require an iron pick for lava.
    const oreTool = /_ore/.test(why) && /кирк|инструмент/.test(why)
    // W169 (w168 s1@147..149m):
    // 1) Low pickaxe reserve warning ("У кирки осталось ~41 удар") during a horizontal y=-54 drift:
    //    refill in place via p.prepare(160) instead of exiting runDeepLava and resetting direction!
    if (!down && !oreTool && /У кирки осталось/i.test(why) && pickRefills < 3) {
      pickRefills++
      await p.prepare(160)
      if (!active()) break
      blocked = 0
      continue
    }
    // 2) Horizontal y=-54 drift hitting unmineable ore (deepslate_redstone_ore/deepslate_gold_ore):
    //    sidestep 2 blocks perpendicularly and keep advancing along the SAME main heading instead of turning 90 deg into a square!
    if (!down && oreTool && oreSidesteps < 4) {
      oreSidesteps++
      const sideDir = dirs[(turn + 1) % 4]
      const sideRes = await step('tunnel', { direction: sideDir, length: 2, nightWork: true, torchEvery: 8, timeoutSeconds: 30 })
      if (!sideRes || !active()) break
      const afterSide = p.position()
      if (afterSide && Math.hypot(afterSide.x - curPos.x, afterSide.z - curPos.z) >= 1) {
        blocked = 0
        continue
      }
    }
    if (/NIGHT_RISK|MOB_|NO_FOOD/.test(why) || !oreTool && /кирк|инструмент/.test(why)) { saveDeepMemo(); return why }
    blocked = moved ? 0 : blocked + 1
    // W8-3a / W9-3 / W11-2: allow 3 rotations around open cave ledges, 4 cardinal directions on surface water
    // or deep lava edges; if all 4 directions hit sea-level water (Slot 3 +23m/+24m), relocate 24 bl. inland once!
    const maxBlocked = /под ступенькой пусто/.test(why) ? 4
      : ((before.y >= 45 && /вода (?:у|на)/.test(why)) || (!down && /лава (?:у|на)/.test(why)) ? 4 : 2)
    if (blocked >= maxBlocked) {
      if (before.y >= 45 && /вода (?:у|на)/.test(why) && surfaceWaterRelocates < 2) {
        const idx = surfaceWaterRelocates++
        let dx = idx === 0 ? 24 : 0
        let dz = idx === 0 ? 0 : 24
        if (visibleWater) {
          const vx = before.x - visibleWater.x
          const vz = before.z - visibleWater.z
          const norm = Math.hypot(vx, vz)
          if (norm >= 0.5) {
            dx = Math.round((vx / norm) * 24)
            dz = Math.round((vz / norm) * 24)
            if (idx > 0) { const tmp = dx; dx = -dz; dz = tmp }
          }
        }
        const g = await step('goto', { x: Math.round(before.x + dx), z: Math.round(before.z + dz), range: 4, surface: 'strict', timeoutSeconds: 30 })
        if (!g || !active()) break
        const movedTo = p.position()
        if (movedTo && Math.hypot(movedTo.x - before.x, movedTo.z - before.z) >= 4) {
          blocked = 0
          straightRun = 0
          continue
        }
      }
      return `две проходки без продвижения: ${why}`
    }
    const walkedEmptyOld = !down && r.detail?.dug === 0 && (r.detail?.walked ?? 0) > 0
    // W12-2b (Slot 4 +48m..+53m): tunnel length=24 in deepslate times out after ~15-16 fresh blocks ("время вышло").
    // That is normal forward progress, NOT an obstruction — continue straight until blocked, dug===0, or straightRun>=64!
    const dugFresh = (Number(r.detail?.dug) || 0) >= 4 || (r.detail?.dug === undefined && movedDist >= 4)
    const freshTimeout = !down && moved && !walkedEmptyOld && /время вышло/i.test(why) && dugFresh
    if (!down && moved && !walkedEmptyOld) { straightRun += movedDist; totalDriftMoved += movedDist }
    else straightRun = 0
    if (/лава/.test(why)) sawLavaOrSound = true
    // W8-3a: match the solid-footing alternative ("лесенку с direction=...") rather than the first
    // "direction=<same>" in the maxFallHp retry hint (Slot 3 re-probed north 3x and lost 20 min!).
    const altHint = /лесенку с direction=(north|east|south|west)/.exec(why)?.[1]
      ?? [...why.matchAll(/direction=(north|east|south|west)/g)].map(m => m[1]).find(d => d !== direction)
    if (altHint && altHint !== direction && dirs.includes(altHint)) {
      turn = dirs.indexOf(altHint)
      straightRun = 0
      hearOff = Math.max(hearOff, 2)
    } else if (!moved || (!!r.detail?.stopped && !freshTimeout) || walkedEmptyOld || straightRun >= 48) {
      // W11-2: if a heard sound directed us into a 0-progress block (Slot 3 repeated west 2x at -61,-54,20),
      // suppress re-listening for 2 legs and rotate past the blocked direction!
      if (!moved && heard) {
        hearOff = Math.max(hearOff, 2)
        lastHeardDir = null
        turn = (dirs.indexOf(direction) + 1) % 4
      } else {
        // W5-3a: NEVER turn 90 degrees after every successful horizontal leg at y=-54 (that created an infinite
        // 8x8 square loop!). Only turn when blocked/stopped, walking an empty old corridor, or after 64 blocks straight.
        turn++
        if (walkedEmptyOld) hearOff = Math.max(hearOff, 2)
      }
      straightRun = 0
    }
  }
  const endPos = p.position()
  const dryReloc = !sawLavaOrSound && totalDriftMoved >= 24 && prevDryBudgets + 1 >= 3
  const noCastReloc = totalDriftMoved >= 16 && prevNoCastBudgets + 1 >= 4
  if (!p.portal() && !p.stopped() && (dryReloc || noCastReloc) &&
      endPos && endPos.y <= DEEP_LAVA_Y + 14) {
    lastDeepMemo = null
    // W199 (w198-l3/s2@66..140m) + W205 (w204-l3/s2,s3,s4 112-115m):
    // climb up to 3 surface legs while making >=2 bl. vertical progress until y>=58, then step 96 bl. horizontally
    // on the surface so the next DeepLavaPortal/ScoutLava starts in a genuinely fresh sector outside <=80 bl. memo!
    for (let upLeg = 0; upLeg < 3 && !p.stopped() && !p.portal(); upLeg++) {
      const yBefore = p.position()?.y ?? 64
      if (yBefore >= 58) break
      const sr = await p.act('surface', { targetY: 64, timeoutSeconds: 120, preferPillar: true })
      if (!sr || sr.status === 'interrupted' || sr.code === 'TACTICAL' || p.stopped() || p.portal()) break
      const yAfter = p.position()?.y ?? yBefore
      if (yAfter - yBefore < 2) break
    }
    const surfPos = p.position()
    if (surfPos && surfPos.y >= 54 && !p.stopped() && !p.portal()) {
      const offsets: Array<[number, number]> = [[96, 0], [0, 96], [-96, 0], [0, -96]]
      const [rx, rz] = offsets[dryRelocRot++ % 4]
      await p.act('goto', { x: Math.round(surfPos.x + rx), z: Math.round(surfPos.z + rz), range: 4, surface: 'strict', timeoutSeconds: 60 })
    }
    return dryReloc
      ? 'сухие проходы на глубине без лавы — выхожу наверх для смены сектора'
      : '4 глубоких прохода без отливки портала — выхожу наверх для смены сектора'
  }
  saveDeepMemo(!p.portal() && !p.stopped())
  return p.portal() ? 'портал подтверждён' : p.stopped() ? 'прервано' : 'бюджет глубокого пути исчерпан'
}

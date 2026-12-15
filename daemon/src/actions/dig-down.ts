'use strict'
// Вниз: колодец (digDown) и лестница (digStairs).
// ---------------------------------------------------------------- dig down
import { collectNearbyDrops } from './gather'
import { hazardAt, FREE_FALL, floorBelow, groundUnder, judgeDrop, dropFields, settleFall, recordDrop } from './drop-judge'
import { STAIR_DIRS, facingDir, dirName, STAIR_DIR_LIST, canFootStep, shaftWayOut, ledgeReport, stepForward,
  standingCell, walkOff, placeTorch } from './stair-steps'
import { descentGuard } from './descent-guard'
// Модуль K (затычка воды) грузится только под ND_DIG_PLUG_WATER=1: песочницы тестов actions (vm с заглушками require) без него.
const plugOn = () => typeof process !== 'undefined' && process.env.ND_DIG_PLUG_WATER === '1'
const digWater = () => require('../mining/dig-water') as typeof import('../mining/dig-water')
const plugWaterEnabled = plugOn
const liquidSeen = (bot, b) => digWater().liquidSeen(bot, b)
const plugBudget = (): ReturnType<typeof import('../mining/dig-water').plugBudget> => plugOn() ? digWater().plugBudget() : { limit: 0, placed: [], tries: new Map() }
const plugVisibleLiquids = (bot, ctl, cells, deadline, budget) => plugOn() ? digWater().plugVisibleLiquids(bot, ctl, cells, deadline, budget) : Promise.resolve(null)
const digVisibleBlock = (bot, block, ctl) => plugOn() ? digWater().digVisibleBlock(bot, block, ctl) : bot.dig(block)
import * as gameClock from '../game-clock'
import { sleep, xyz } from '../movement'
import { equipBestTool, missingHarvestTool, countItems, diffItems, toolShortfall, toolStatus, SWINGS_PER_LEVEL } from '../items'
import { withTimeout, placeBlockAt, pickFiller, FALLING } from '../build'
// ND_OW_STAIR_QUICKBREAK=1: ступень ломает быстрые блоки без инструмента добычи, как штрек (dig-core quickBreak): снег на склоне
// стопорил спуск «snow_block голыми руками не ломается» (C12/C5b: 16 дневных остановок). Ленивый require — песочницы actions.
const digCore = () => {
  try { return require('../mining/dig-core') as typeof import('../mining/dig-core') } catch { return null }
}
const stairQuickBreak = (bot, b) => typeof process !== 'undefined' && process.env.ND_OW_STAIR_QUICKBREAK === '1' &&
  !!digCore()?.quickBreak(bot, b)
const checkPickShortfall = (bot, mcData, opts) => {
  const dc = digCore()
  return dc ? dc.pickaxeShortfall(bot, mcData, opts) : toolShortfall(bot, mcData, opts)
}
const equipDigPick = (bot, b) => {
  const dc = digCore()
  return dc ? dc.equipBestDigTool(bot, b) : equipBestTool(bot, b)
}
const carriedPickBudget = (bot) => {
  const dc = digCore()
  return dc ? dc.pickaxeBudget(bot) : null
}
// Stone does not lie around on the surface; getting to it means going down.
// Straight down is how players die to lava, so check two blocks ahead before
// every swing and refuse rather than gamble.
async function digDown (session, ctl, p: any = {}) {
  // A staircase is a different shape of the same intent, so it lives behind
  // the same tool rather than a thirty-fifth one the brain has to learn.
  if (p.mode === 'stairs' || p.mode === 'лестница') return digStairs(session, ctl, p)
  const { depth = 5, maxFallHp = 0 } = p
  const bot = session.bot
  const mcData = session.mcData
  const before = countItems(bot)
  let dug = 0
  const drops = []
  // Health this call has already paid for drops out of maxFallHp.
  let spent = 0
  // The shaft is a column the mob drops into from above or walks into from the
  // cave it breaks; the guard's faces are the cell over the head and that mouth.
  const guard = descentGuard(session, { again: 'mc_dig_down mode=shaft' })
  const finish = (stopped, ledge?: any) => finishDig(bot, ctl, before, dug, stopped, { drops, ledge, guard })
  // Its own deadline, the way digStairs has had one all along. Without it the
  // shaft could only ever be stopped from outside by runIntent, and until today
  // that path answered `timeout` with no detail at all: the blocks were dug and
  // the report was thrown away. session.js hands down the very number it
  // budgeted the intent with and keeps twenty seconds more for itself, so
  // stopping here is the normal ending and the brain gets numbers rather than a
  // bare clock. The fallback repeats session.js's formula for a direct call.
  const deadline = gameClock.now() + Math.max(10, Math.min(600,
    p.budgetSeconds ?? p.timeoutSeconds ?? (25 + Math.max(1, Math.min(128, depth)) * 4))) * 1000

  for (let i = 0; i < depth && !ctl.aborted; i++) {
    if (gameClock.now() >= deadline) {
      return finish(`время вышло на ${dug}-м блоке`)
    }
    // Before the swing: a swing is seconds and the answer to a mob is a block.
    const alarm = await guard.check()
    if (alarm) return finish(alarm)
    const feet = bot.entity.position.floored()
    const below = bot.blockAt(feet.offset(0, -1, 0))
    const under = bot.blockAt(feet.offset(0, -2, 0))
    if (!below) break
    if (below.name === 'bedrock') break

    if (under && /lava/.test(under.name)) {
      return finish('под ногами лава — дальше не копаю')
    }
    if (under && under.name === 'water') {
      return finish('под ногами вода — дальше не копаю')
    }
    // A cave two below used to be a flat «дальше не копаю», and on the run of
    // 2026-09-15 that sentence ended the whole trip at y=1 with the floor five
    // blocks down for two points out of eighteen. The same verdict the staircase
    // uses decides it now: a free drop is taken, a paid one only when the call
    // said how much it will pay, and the refusal names that parameter.
    let jump = null
    if (under && under.boundingBox === 'empty') {
      const deeper = bot.blockAt(feet.offset(0, -3, 0))
      if (deeper && deeper.boundingBox === 'empty') {
        const verdict: any = judgeDrop(session, bot, feet, groundUnder(bot, feet, 32, [below.position]),
          maxFallHp, spent, 'mc_dig_down mode=shaft')
        if (!verdict.ok) {
          // A retry is a way on only while it is one: lava, a bottomless cave
          // and a price no health can pay name no call, and the shaft used to
          // stop right there, on a sentence with nothing to do in it.
          const out = verdict.retry ? null : shaftWayOut(bot, feet, verdict.fall)
          return finish(`под ногами пустота (пещера) — ${verdict.text}${out ? `; ${out.text}` : ''}`,
            { at: xyz(feet), mode: 'shaft', ...dropFields(verdict), ...(out ? out.fields : {}) })
        }
        jump = { verdict, hp: bot.health ?? 20 }
      }
    }

    const problem = missingHarvestTool(bot, below, mcData)
    if (problem) return finish(problem)

    await equipDigPick(bot, below)
    await bot.dig(below)
    dug++
    if (!jump) {
      await sleep(450) // let the body drop into the hole before the next swing
      continue
    }
    await settleFall(bot, ctl, feet.y, jump.verdict.fall)
    const fell = feet.y - bot.entity.position.floored().y
    if (fell > 0) spent += recordDrop(drops, bot, feet, fell, jump)
  }

  return finish(null)
}

async function finishDig (bot, ctl, before, dug, stopped, { drops = [], ledge = null, guard = null }: any = {}) {
  await collectNearbyDrops(bot, ctl, { radius: 4, timeoutMs: 4000 })
  return {
    dug,
    gained: diffItems(before, countItems(bot)),
    depth: xyz(bot.entity.position),
    drops: drops.length ? drops : undefined,
    ...(guard ? guard.report() : {}),
    ledge: ledge || undefined,
    stopped: stopped || undefined
  }
}

// A staircase instead of a shaft. Costs one extra block per level and is worth
// it every time: you can walk back up it, you cannot fall down it, and it does
// not leave the bot stranded at the bottom of a hole pathfinder cannot climb.
// The vertical shaft is still the right answer when the only goal is depth.
// `call` is how the caller's own tool is named in a refusal: mc_recover digs
// with this same staircase, and «прыгну, если позовёшь mc_dig_down» sent from
// inside it would name a sixteen-level dig past the pile instead of the retry.
//
// По шагам: startStairs ставит контекст sc — всё, что было замыканием digStairs (бывшие let — поля sc);
// уровень — три ступени над кадром lv (клетки ступени, прыжок, ночная работа): stairsFooting (проверки и опора),
// stairsCut (вырубка клеток), stairsDescend (шаг вниз, счёт уровней, факел, подбор); ответ 'stop' — прежний
// break. stairsReport — итог.
interface StairsCtx {
  session: any; ctl: any; bot: any; mcData: any; dir: any; dx: any; dz: any; want: any; deadline: any; again: any;
  before: any; from: any; drops: any; guard: any; torchEvery: any; maxFallHp: any; nightWork: any;
  cut: any; stalls: any; torches: any; stopped: any; noFooting: any; bridged: any; propped: any; underside: any;
  spent: any; ledge: any; nightRefusal?: any; lowHp?: true; oreBlocked?: boolean; stepBlocked?: boolean; plugs: ReturnType<typeof plugBudget>
}

interface StairsLevel { feet: any; head: any; mid: any; low: any; land: any; drop: any; jump: any; work: any }

async function digStairs (session, ctl, {
  depth = 16, direction = null, torchEvery = 6, timeoutSeconds = 240, maxFallHp = 0, call = null, nightWork = false
}: any = {}) {
  const sc = startStairs(session, ctl, { depth, direction, torchEvery, timeoutSeconds, maxFallHp, call, nightWork })
  const { want } = sc

  // Loop on levels delivered, not swings taken: the caller asked for a depth,
  // and a lip-stop that costs an iteration should not cost a metre of descent.
  // The iteration cap is only a runaway guard.
  let oreTurns = 0
  let stepTurns = 0
  for (let i = 0; sc.cut < want && i < want * 3 + 6 && !ctl.aborted; i++) {
    const lv = {} as StairsLevel
    sc.oreBlocked = false
    sc.stepBlocked = false
    if (await stairsFooting(sc, lv) === 'stop') break
    if (await stairsCut(sc, lv) === 'stop') {
      // W5-3b: hitting an unmineable ore (e.g. deepslate_gold_ore with a stone pick) rotates 90 deg
      // clockwise honestly (no x-ray) instead of hard-aborting the entire deep staircase descent.
      if (sc.oreBlocked && oreTurns < 3) {
        const ndx = -sc.dz, ndz = sc.dx
        sc.dx = ndx; sc.dz = ndz; sc.dir = [ndx, ndz]
        sc.stopped = null; sc.oreBlocked = false
        oreTurns++
        continue
      }
      break
    }
    if (await stairsDescend(sc, lv) === 'stop') {
      // W17C (w17b-l2-ow slot-1): if the very first step in `dir` fails to advance in daytime, rotate 90 deg
      // clockwise honestly instead of aborting on a single wedged/obstructed face.
      if (sc.stepBlocked && sc.cut === 0 && !sc.nightWork && stepTurns < 3) {
        const ndx = -sc.dz, ndz = sc.dx
        sc.dx = ndx; sc.dz = ndz; sc.dir = [ndx, ndz]
        sc.stopped = null; sc.stepBlocked = false
        stepTurns++
        continue
      }
      break
    }
    oreTurns = 0
    stepTurns = 0
  }

  return stairsReport(sc)
}

function startStairs (session, ctl, { depth, direction, torchEvery, timeoutSeconds, maxFallHp, call, nightWork }): StairsCtx {
  const bot = session.bot
  const mcData = session.mcData
  const dir = direction && STAIR_DIRS[direction] ? STAIR_DIRS[direction] : facingDir(bot)
  const [dx, dz] = dir
  const want = Math.max(1, Math.min(128, depth))
  const deadline = gameClock.now() + Math.max(10, Math.min(600, timeoutSeconds)) * 1000
  const again = call || `mc_dig_down mode=stairs direction=${dirName(dir)}`

  const before = countItems(bot)
  const from = xyz(bot.entity.position)
  let cut = 0
  let stalls = 0
  let torches = 0
  let stopped = null
  // Not «this direction did not work» but «direction is not what is wrong here».
  // Whoever loops over the four outside reads this instead of parsing Russian.
  let noFooting = false
  // Steps founded on a block we placed, and how many of those needed a prop in
  // the open step cell first — the case that used to end the trip.
  let bridged = 0
  let propped = 0
  // Of the bridged steps, those whose block went against the underside of the
  // one above it — the placement no run has yet seen the server accept.
  let underside = 0
  const drops = []
  let spent = 0
  let ledge = null
  const guard = descentGuard(session, { dir, again, own: !call })

  ctl.onAbort.push(() => { try { bot.clearControlStates() } catch {} })
  return {
    session, ctl, bot, mcData, dir, dx, dz, want, deadline, again, before, from, drops, guard, torchEvery, maxFallHp, nightWork,
    cut, stalls, torches, stopped, noFooting, bridged, propped, underside, spent, ledge, plugs: plugBudget()
  }
}

// Начало уровня: время, здоровье, кирка, взгляд, клетки ступени, опасность, опора над пещерой или прыжок в неё.
async function stairsFooting (sc: StairsCtx, lv: StairsLevel, opened = false): Promise<'stop' | undefined> {
  const { session, bot, mcData, dir, dx, dz, deadline, again, guard, maxFallHp } = sc
  if (gameClock.now() >= deadline) { sc.stopped = `время вышло на ${sc.cut}-й ступеньке`; return 'stop' }
  const hp = bot.health ?? 20
  const hpDisplay = hp > 0 ? Math.ceil(hp) : 0
  if (hp < 6) { sc.lowHp = true; sc.stopped = `здоровья ${hpDisplay} — дальше не копаю`; return 'stop' }

  const worn = checkPickShortfall(bot, mcData, { need: SWINGS_PER_LEVEL })
  if (worn) { sc.stopped = worn; return 'stop' }

  // Once at the top of every level and again before every swing below: a
  // step is three cells of rock, several seconds, and a zombie covers the
  // whole watch radius inside one step (the climb measured that as eight hits
  // and no wall, survival.js stairStep).
  const alarm = await guard.check()
  if (alarm) { sc.stopped = alarm; return 'stop' }

  const feet = standingCell(bot)
  if (opened && !feet.equals(lv.feet)) { sc.stopped = 'сбило со ступени во время копки — заново оцени проход'; return 'stop' }
  // Stepping from feet down to (dir, -1): the body walks through the two
  // cells at its own height and drops into the one below them.
  const head = feet.offset(dx, 1, dz)
  const mid = feet.offset(dx, 0, dz)
  const low = feet.offset(dx, -1, dz)
  const land = feet.offset(dx, -2, dz)

  const wet = await plugVisibleLiquids(bot, sc.ctl, [head, mid, low], deadline, sc.plugs)
  if (wet) { sc.stopped = wet; return 'stop' }
  const hz = hazardAt(bot, [head, mid, low])
  if (hz) { sc.stopped = `${hz} — дальше не копаю`; return 'stop' }
  // W17B (P0 suffocation): sand/gravel column over `head` collapses into the staircase on cut
  // (drags water in if wet, or exceeds stairsCut's 1-retry budget on multi-block columns at night).
  if (!opened) {
    const overHead = bot.blockAt(head.offset(0, 1, 0))
    if (overHead && FALLING.has(overHead.name)) {
      let fallDepth = 0
      let wetFall = false
      for (let dy = 1; dy <= 4; dy++) {
        const cell = head.offset(0, dy, 0)
        const fb = bot.blockAt(cell)
        if (!fb || !FALLING.has(fb.name)) {
          if (fb && (fb.name === 'water' || /lava/.test(fb.name))) wetFall = true
          break
        }
        fallDepth++
        for (const [ox, oz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nb = bot.blockAt(cell.offset(ox, 0, oz))
          if (nb && (nb.name === 'water' || /lava/.test(nb.name))) wetFall = true
        }
      }
      if (wetFall) { sc.stopped = `над ступенькой сыпучий ${overHead.name} у жидкости — дальше не копаю`; return 'stop' }
      if (sc.nightWork && fallDepth >= 2) { sc.stopped = `над ступенькой колонна сыпучего ${overHead.name} — ночью не подкапываю`; return 'stop' }
    }
  }
  const lowBlock = bot.blockAt(low)
  if (lowBlock && lowBlock.name === 'bedrock') { sc.stopped = 'бедрок — ниже не пройти'; return 'stop' }

  // Nothing to land on means a cave under the step. Bridging keeps the
  // staircase walkable both ways, but a block can only be placed against a
  // solid neighbour and over open cave there frequently is none — that is
  // exactly where the first real descent stopped, at y=-27 with four
  // directions all refusing. A cave is not an obstacle on the way down, it is
  // a free thirty blocks, so drop into it when the floor is close enough to
  // land on unhurt, and only bridge when it is not.
  //
  // Order, and why: free drop, then support, then a paid drop, then refuse.
  // Support comes BEFORE any cutting: the cell under the step has no face of
  // its own over a cave, but until the step is cut the step block is a face
  // (its underside), and when the step cell is already open — the run of
  // 2026-09-15 stopped on exactly that lip, eight legs at 160,40,120 and down —
  // a prop in it against the side of our own floor makes one. The prop is cut
  // out again as the step itself, so the staircase keeps its shape and costs
  // one block per level over the cave. Health comes after blocks because
  // health is the resource whose shortage ends the trip, and every step gives
  // back two or three cobblestone.
  if (plugWaterEnabled() && !opened) {
    Object.assign(lv, { feet, head, mid, low, land, drop: 1, jump: null })
    return
  }
  const under = bot.blockAt(land)
  let drop = 1
  let jump = null
  if (!under || under.boundingBox !== 'block') {
    const reach = floorBelow(bot, low, FREE_FALL)
    if (reach !== null) {
      drop = reach
    } else {
      const put = await placeBlockAt(bot, land, { steady: true, prop: low, ...(plugWaterEnabled() ? { honest: true, exactAim: true, ctl: sc.ctl } : {}) })
      if (put.ok) {
        sc.bridged++
        if (put.prop) sc.propped++
        if (put.face === 'bottom') sc.underside++
      } else {
        const verdict: any = judgeDrop(session, bot, mid, groundUnder(bot, mid, 32, [low]), maxFallHp, sc.spent, again)
        if (verdict.ok) {
          drop = verdict.fall
          jump = { verdict, hp: bot.health ?? 20 }
        } else {
          // Asked before the answer is written rather than after: whether the
          // other three directions are worth a leg of the trip is the one thing
          // the caller cannot work out from the words on its own.
          const canBuild = !!pickFiller(bot, { steady: true })
          const other = STAIR_DIR_LIST
            .filter(d => d[0] !== dx || d[1] !== dz)
            .find(d => canFootStep(bot, feet, d[0], d[1], canBuild))
          sc.noFooting = !other && !canFootStep(bot, feet, dx, dz, canBuild)
          ;({ stopped: sc.stopped, ledge: sc.ledge } = ledgeReport(bot, feet, dir, put, other, sc.noFooting, verdict, { canBuild, call: again }))
          return 'stop'
        }
      }
    }
  }
  Object.assign(lv, { feet, head, mid, low, land, drop, jump })
}

// Вырубить клетки ступени (и убедиться, что блок и правда ушёл), взгляд после, ночная работа.
async function stairsCut (sc: StairsCtx, lv: StairsLevel): Promise<'stop' | undefined> {
  const { ctl, bot, mcData, guard, nightWork } = sc
  const { feet, head, mid, low } = lv
  let refused = null
  for (const cell of [head, mid, low]) {
    if (ctl.aborted) break
    const wet = await plugVisibleLiquids(bot, ctl, [head, mid, low], sc.deadline, sc.plugs)
    if (wet) { refused = wet; break }
    const b = bot.blockAt(cell)
    if (!b || b.boundingBox === 'empty') continue
    const seen = await guard.check()
    if (seen) { refused = seen; break }
    const problem = stairQuickBreak(bot, b) ? null : missingHarvestTool(bot, b, mcData)
    if (problem) {
      if (/_ore$/.test(b.name)) sc.oreBlocked = true
      refused = problem
      break
    }
    // ND_OW_GRAVEL_SETTLE=1: песок/гравий над клеткой падает через ~10 тиков после вскрытия (2 тика задержки + падение блока);
    // перечитать клетку сразу — увидеть воздух и шагнуть под колонну (удушья C2–C9).
    const settle = typeof process !== 'undefined' && process.env.ND_OW_GRAVEL_SETTLE === '1' && FALLING.has(bot.blockAt(cell.offset(0, 1, 0))?.name)
    try {
      await equipDigPick(bot, b)
      await withTimeout(digVisibleBlock(bot, b, ctl), 20000, 'блок не ломается')
    } catch (e) {
      refused = e.message
      break
    }
    if (settle) await sleep(600)
    // Verify rather than trust. Gravel refills the slot as fast as we empty
    // it, and a swing the server quietly refuses returns without error and
    // leaves the block standing — the bot then walks onto the step instead of
    // into it, and the staircase flattens. One retry, then give up honestly.
    const wetAfter = await plugVisibleLiquids(bot, ctl, [head, mid, low], sc.deadline, sc.plugs)
    if (wetAfter) { refused = wetAfter; break }
    const left = bot.blockAt(cell)
    if (left && left.boundingBox !== 'empty') {
      try {
        await equipDigPick(bot, left)
        await withTimeout(digVisibleBlock(bot, left, ctl), 20000, 'блок не ломается')
      } catch (e) {
        refused = e.message
        break
      }
      const still = bot.blockAt(cell)
      if (still && still.boundingBox !== 'empty') {
        refused = `${still.name} на ${cell.x},${cell.y},${cell.z} не ломается`
        break
      }
    }
  }
  if (refused) { sc.stopped = refused; return 'stop' }
  const wetFinal = await plugVisibleLiquids(bot, ctl, [head, mid, low], sc.deadline, sc.plugs)
  if (wetFinal) { sc.stopped = wetFinal; return 'stop' }
  // The last cell cut is the one most likely to have opened a cave, and the
  // step itself is the next second or so.
  const opened = await guard.check()
  if (opened) { sc.stopped = opened; return 'stop' }
  if (plugWaterEnabled() && await stairsFooting(sc, lv, true) === 'stop') return 'stop'
  const nightSafety = nightWork ? require('../night-work') as typeof import('../night-work') : null
  // W3-3b: при безопасном спуске в пещеру (lv.drop > 1, пол проверен floorBelow/judgeDrop)
  // оценивать риск на реальной клетке приземления, а не в воздухе на low (где !floor давало 3600 с).
  const nightTarget = lv.drop > 1 ? feet.offset(sc.dx, -lv.drop, sc.dz) : low
  const work = nightSafety ? (process.env.ND_NIGHT_FAIL_KEY === '1'
    ? await nightSafety.prepareStep(bot, ctl, nightTarget, feet, 3.25, 3)
    : { ...nightSafety.step(bot, nightTarget, feet, 3.25, undefined, 3), torchPlaced: false, nightRefusal: undefined }) : null
  if (work?.torchPlaced) sc.torches++
  if (work?.stopped) {
    sc.nightRefusal = work.nightRefusal
    const cover = await (require('../night-work') as typeof import('../night-work')).closeBehind(bot, ctl, mid)
    sc.stopped = `${work.stopped}; ${cover || 'проход закрыт перед собой'}`
    return 'stop'
  }
  lv.work = work
}

// Шаг на ступень (или с уступа в пещеру), дождаться высоты, счёт уровней, взгляд, факел, подбор.
async function stairsDescend (sc: StairsCtx, lv: StairsLevel): Promise<'stop' | undefined> {
  const { ctl, bot, dir, dx, dz, drops, guard, torchEvery } = sc
  const { feet, low, drop, jump, work } = lv
  // Into a drop the body goes by walkOff, which lands it in the column the
  // drop was judged on; a free three-block drop that drifts onto a deeper
  // floor next door is a paid one nobody agreed to.
  if (drop > 1) {
    if (!await walkOff(bot, ctl, low, dir, feet.y)) { sc.stopped = 'не смог сойти с уступа в пещеру'; return 'stop' }
  } else {
    // W17C (w17b-l2-ow slot-1): clear any stale sneak/back control state before stepping down, and if feet/head
    // are caught in a trapping partial block (e.g. shipwreck oak_trapdoor/door/cobweb), break it and retry once.
    try { bot.clearControlStates() } catch {}
    let stepped = await stepForward(bot, ctl, low)
    if (!stepped && !ctl.aborted) {
      const trapRe = /trapdoor|door|cobweb|fence_gate|slab|stairs|vine|berry_bush|powder_snow|carpet|snow$/
      for (const cell of [feet, feet.offset(0, 1, 0)]) {
        const tb = bot.blockAt(cell)
        if (!tb || tb.name === 'air' || tb.name === 'cave_air' || /water|lava/.test(tb.name)) continue
        if (tb.boundingBox === 'block' || trapRe.test(tb.name)) {
          try {
            await equipDigPick(bot, tb)
            await withTimeout(digVisibleBlock(bot, tb, ctl), 6000, 'блок в ногах не ломается')
          } catch {}
        }
      }
      try { bot.clearControlStates() } catch {}
      const ceilClear = bot.blockAt(feet.offset(0, 2, 0))?.boundingBox !== 'block'
      if (ceilClear) {
        try { bot.setControlState('jump', true); await sleep(120); bot.setControlState('jump', false) } catch {}
      }
      stepped = await stepForward(bot, ctl, low.offset(dx * 0.35, 0, dz * 0.35), 1800)
    }
    if (!stepped) { sc.stepBlocked = true; sc.stopped = 'не смог шагнуть на ступеньку'; return 'stop' }
  }

  // Confirm the body is standing IN the step, not on its lip. Planning the
  // next cut from the old level flattens the staircase into a corridor —
  // measured: 20 steps for 13 levels. Waiting for onGround alone is not
  // enough, because standing on the edge is also "on ground"; the height has
  // to have actually changed.
  // A long drop needs a long wait: twelve blocks take most of a second in the
  // air, and reading the height mid-fall counts a stall.
  const settleFor = drop > 1 ? 1500 + drop * 150 : 1200
  let settle = gameClock.now() + settleFor
  while (gameClock.now() < settle && !ctl.aborted) {
    if (bot.entity.position.floored().y <= low.y && bot.entity.onGround) break
    if (drop > 1 && bot.entity.position.floored().y < feet.y && bot.entity.onGround) break
    await sleep(60)
  }
  // Still on the lip. The second push used to aim at the same column centre,
  // and stepForward counts half a block short of that as arrived — so it
  // returned without a tick of walking, from exactly the spot where a body
  // whose hitbox still overhangs the edge stands on it. That is the flattened
  // staircase above, and over a cave it is also a decided drop not taken.
  // Aim past the centre: in rock the uncut wall ahead stops the body anyway,
  // on a bridged step the landing block is still under it at +0.4.
  if (bot.entity.position.floored().y >= feet.y && !ctl.aborted) {
    await stepForward(bot, ctl, low.offset(dx * 0.4, 0, dz * 0.4), 900)
    settle = gameClock.now() + settleFor
    while (gameClock.now() < settle && !ctl.aborted) {
      if (bot.entity.position.floored().y < feet.y && bot.entity.onGround) break
      await sleep(60)
    }
  }
  if (jump) {
    await sleep(400) // fall damage lands on the landing tick, update_health a packet later
    const fell = feet.y - bot.entity.position.floored().y
    if (fell > 0) sc.spent += recordDrop(drops, bot, feet, fell, jump)
  }

  // Count levels actually gained, not swings taken. A step that cut its cells
  // but left the body at the same height is not progress, and three of those
  // in a row means something is in the way that another lap will not move.
  const gainedLevels = feet.y - bot.entity.position.floored().y
  if (gainedLevels > 0) {
    // A step into a cave can be worth several levels at once, and the caller
    // asked for depth, not for swings.
    sc.cut += gainedLevels
    sc.stalls = 0
  } else if (++sc.stalls >= 3) {
    sc.stopped = 'ступенька не углубляется — что-то мешает'
    return 'stop'
  }
  // Before the torch and the pickup: the pickup walks for up to two and a half
  // seconds every fourth level, the longest stretch of a level with no look.
  const landed = await guard.check()
  if (landed) { sc.stopped = landed; return 'stop' }
  if (work?.close) {
    sc.stopped = await (require('../night-work') as typeof import('../night-work')).closeBehind(bot, ctl, feet)
    if (sc.stopped) return 'stop'
  }
  // Light the step we just left. An unlit staircase is a mob spawner pointed
  // at our own back — the run that died at depth was killed by something that
  // spawned in the dark behind it, not by anything it dug into.
  if (!work?.close && torchEvery > 0 && sc.cut % torchEvery === 0 && await placeTorch(bot, feet)) sc.torches++

  // Collecting after every step costs more than the cobblestone is worth.
  if (!work?.close && sc.cut % 4 === 0) await collectNearbyDrops(bot, ctl, { radius: 3, timeoutMs: 2500 })
}

// Итог лестницы. После цикла sc больше не меняется.
async function stairsReport (sc: StairsCtx) {
  const { ctl, bot, dir, from, before, drops, guard, nightWork, cut, torches, bridged, propped, underside, noFooting, ledge,
    stopped } = sc
  if (!nightWork) await collectNearbyDrops(bot, ctl, { radius: 4, timeoutMs: 4000 })
  // Swings left matters more the deeper we are: the climb home is three digs a
  // level, so the brain has to be able to turn back while it still can.
  const picks = toolStatus(bot, 'pickaxe')
  const carriedTotal = carriedPickBudget(bot)
  return {
    ...(plugWaterEnabled() ? { liquidPlugs: sc.plugs.placed } : {}),
    mode: 'лестница',
    direction: dirName(dir),
    from,
    at: xyz(bot.entity.position),
    steps: cut,
    torches,
    bridged,
    propped,
    underside,
    drops: drops.length ? drops : undefined,
    gained: diffItems(before, countItems(bot)),
    pickaxeLeft: carriedTotal !== null ? Math.max(picks.total, carriedTotal) : picks.total,
    // The sum alone misled try-tools into reading 135 as "the give did not
    // land": it was five swings of worn iron plus a fresh stone pick the
    // autopilot had just made. A brain reading the sum has the same blind
    // spot — it cannot see that the tool in hand is one block from breaking.
    pickaxes: picks.count ? picks.tools : undefined,
    directionWontHelp: noFooting || undefined,
    ...guard.report(),
    ledge: ledge || undefined,
    nightRefusal: sc.nightRefusal,
    lowHp: sc.lowHp,
    stopped: stopped || undefined
  }
}

export { digDown, digStairs }

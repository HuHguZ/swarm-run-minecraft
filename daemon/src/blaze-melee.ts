// Бой у спавнера ифритов «мечом по месту» (ND_BLAZE_MELEE=1, 16.10, Claude-сим). Сцены у спавнера (blz-scene, tw-n23):
// holdSpawner с коробкой/окном/«тишиной» давал 0–1 стержня и смерти — тело строило коробку и «лечилось» под ударами ифритов
// вплотную, а под огнестойкостью стояло в 4 бл. от ифритов и не подходило (bfr-5974-601: 400 с, 1 взмах).
// Механика (jar 1.21.11, Blaze$BlazeAttackGoal.tick): d² < 4 — удар вплотную раз в 20 тиков и полёт к цели; дальше, при луче, —
// очередь: заряд 60 тиков, 3 шара через 6, откат 100; ифрит сам не подлетает, пока видит цель. Значит, ифрита в досягаемости бить
// сразу (не строить и не лечиться под ним), к ифриту на высоте глаз ±2 — подходить; без огнестойкости — щит к заряженному,
// отлёжка в коробке (boxRest) при малом хп, когда вплотную никого. Удар — только по тому, что видит прицел (pick.aim/canHit).
import * as gameClock from './game-clock'
import { goals } from 'mineflayer-pathfinder'
import { sleep, xyz } from './movement'
import { countOf } from './items'
import { OTHER_FOES } from './blaze/targets'
import { knownEntities } from './perception/eyes'
const Vec3: typeof import('vec3').Vec3 = require('vec3')

const REACH = 2.95
const isWeapon = it => !!it && /_(sword|axe)$|^(mace|trident)$|_spear$/.test(it.name)

const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)
// Клетка помоста для подъёма или спуска к нему (ND_BLZ_CLIMB) или null — тело уже на уровне помоста, далеко или клеток нет.
// Выше помоста на 3+ — тоже к нему (bzC3-s17-1 21.10: тело на 8 выше трона, 711 «к ифриту» без единого удара, FR кончился).
// Клетки пола помоста по шаблону MonsterThrone: ноги на уровне спавнера, в ±2 от него (любой поворот), где можно стоять.
function plinthCells (bot, spawner) {
  const { standable }: typeof import('./walkable') = require('./walkable')
  const cells = []
  for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) if ((dx || dz) && standable(bot, spawner.offset(dx, 0, dz))) cells.push(spawner.offset(dx, 0, dz))
  return cells
}
const onPlinth = (bot, spawner) => Math.abs(bot.entity.position.y - spawner.y) < 0.6 && flat(bot.entity.position, spawner.offset(0.5, 0, 0.5)) <= 3

function climbCell (bot, spawner, blazes) {
  const me = bot.entity.position, cells = []
  if (spawner) {
    if (me.y >= spawner.y - 1.5 && me.y <= spawner.y + 2.5 || flat(me, spawner) > 24) return null
    cells.push(...plinthCells(bot, spawner))
  } else {
    const { floorUnder }: typeof import('./blaze/post') = require('./blaze/post')
    for (const e of blazes) {
      // Спавнер не виден — только вверх: ифрит, отдыхающий ниже, — не помост (мог слететь на землю под троном).
      if (e.position.y < me.y + 2.5 || flat(me, e.position) > 16) continue
      const f = floorUnder(bot, e.position)
      if (f && f.y >= me.y + 2.5) cells.push(f)
    }
  }
  // Без спавнера — нижний из полов ифритов (мост перед троном раньше стены помоста: bzC3-s17-2 — цель на стене y71, 7 срывов подъёма).
  return cells.sort((a, b) => (spawner ? 0 : a.y - b.y) || flat(me, a) - flat(me, b))[0] || null
}

async function meleeCamp (session, ctl, { spawner, want, deadline, dead, allowRanged = false, setPhase = (_: string) => {}, holdForExit }: any) {
  const bot = session.bot
  const B: typeof import('./blaze') = require('./blaze')
  const pick: typeof import('./pick') = require('./pick')
  const actions: typeof import('./actions') = require('./actions')
  const guard = (require('./combat') as typeof import('./combat')).makeShield(session, ctl, { shield: 'ranged' })
  const radar = B.makeRadar(bot)
  const skeletons = process.env.ND_BLAZE_SKELETON === '1'
  // ND_BLAZE_STANCE=1 (поток blz 21.10): ближний удар ифрита — только при d² < 4 по ногам и луче (BlazeAttackGoal.tick), а меч достаёт
  // с 2.95 от глаз до рамки: бить с 2–2.9, к ифриту подходить на 2.4 (не под него), между взмахами шаг назад, если он ближе 2; ждать в 3–4
  // от спавнера, не в 2. Сбор под FR — когда ни у тела, ни у стержня нет ифрита ближе 2. bf12-s18-2: 13 убийств, урон 28 — весь ближний
  // («меч» 18, «жду ифритов» 6), 6 стержней лежали несобранными.
  const stance = process.env.ND_BLAZE_STANCE !== '0'
  const crowdRun = process.env.ND_BLZ_CROWD_RUN === '1'
  // ND_BLZ_DODGE=1 (blz 21.10, пользователь: «спидраннеры уворачиваются и мечом быстро забивают; для сильного бота нет разницы, есть
  // огнестойкость или нет»): без FR — уклонение от шара (видимая сущность со скоростью, радар: прямая проходит у тела, долёт ≤ 0.8 с) рывком
  // поперёк линии огня, и бой дальше без FR (не стоп «без неё бой не веду», подъём на помост и без зелья).
  // ND_BLZ_REFLEX=1 (blaze 27.10): рефлекс уклонения каждый тик (blaze/dodge.ts) вместо ветки DODGE цикла; пока он ведёт ноги, цикл
  // только бьёт того, кто в досягаемости, и не ходит (base1-s15: без FR 67 урона из 67 — шары и огонь, 29 из них «жду ифритов» стоя).
  // W37 (w36-l25-ne-run s3@15..20m: 0 убийств и смерть на спавнере, т.к. ND_BLZ_REFLEX и ND_BLZ2_WALL были выкл.
  // по умолчанию вне try-lab-ne-blaze, где они дали avg 303.5с / 25 убийств / 0 несобранных стержней!): включаем по умолчанию.
  const reflexOn = process.env.ND_BLZ_REFLEX !== '0'
  // ND_BLZ_UNDERHIT=1 (blaze 27.10): без FR — и к ифритам на 2..4.2 выше глаз (смещение высоты triangle(0.5, 6.891) держит их над
  // целью): из-под них удар достаёт, ближний удар ифрита — нет. rx8: «жду ифритов» 119 с из 225 — ифриты рядом, но выше ±2.
  const underHit = process.env.ND_BLZ_UNDERHIT === '1'
  const coverOn = process.env.ND_BLZ_COVER !== '0'
  const wallOn = process.env.ND_BLZ2_WALL !== '0'
  const wall = { nextAt: 0, skip: new Map<any, number>() }
  const fillerCount = () => bot.inventory.items().filter(i => /^(cobblestone|cobbled_deepslate|netherrack|blackstone|basalt|smooth_basalt|stone|dirt|nether_bricks|soul_soil|andesite|diorite|granite|tuff)$/.test(i.name)).reduce((n, i) => n + i.count, 0)
  // Уклонение без FR включено по умолчанию (AGENTS.md: бой без FR через уклонение/укрытие/щит, а не отказ).
  const dodge = process.env.ND_BLZ_DODGE !== '0' && !reflexOn
  // Клетки шага по (ux, uz) на 1 и 2: ноги и голова пусты, без лавы/огня, пол не глубже 3, не магма.
  const safeStep = (ux: number, uz: number) => {
    const me = bot.entity.position
    for (const k of [1, 2]) {
      const q = me.offset(ux * k, 0, uz * k).floored()
      const feet = bot.blockAt(q), head = bot.blockAt(q.offset(0, 1, 0))
      if (!feet || !head || feet.boundingBox !== 'empty' || head.boundingBox !== 'empty' || /lava|fire/.test(feet.name + head.name)) return false
      let floor = false
      for (let d = 1; d <= 3 && !floor; d++) { const f = bot.blockAt(q.offset(0, -d, 0)); if (f && /lava|fire|magma/.test(f.name)) return false; floor = !!f && f.boundingBox === 'block' }
      if (!floor) return false
    }
    return true
  }
  const feetDist = e => e.position.distanceTo(bot.entity.position)
  const hasFoodInv = () => bot.inventory.items().some(i => /cooked|bread|apple|carrot|potato|steak|porkchop|mutton|chicken|rabbit|cod|salmon|beef|melon_slice|stew|berries/.test(i.name))
  // Шаг назад от ифрита (лицом к нему): клетка за спиной — пол без лавы и обрыва, ноги и голова пусты.
  // W57 (w56-l25-ne-run s3@11м: у спавнера (85,77,12) backstep(340) без sneak шагнул за край балкона → падение 15 бл. до (74,62,2)!):
  // проверяем пол на 1.0 и 1.8 бл. назад; если на 1.8 бл. обрыв — зажимаем sneak и ограничиваем шаг 180мс!
  const backstep = async (e, ms = 240) => {
    const me = bot.entity.position.clone(), dx = me.x - e.position.x, dz = me.z - e.position.z, L = Math.hypot(dx, dz) || 1
    const c = me.offset(dx / L, 0, dz / L).floored()
    const c2 = me.offset((dx / L) * 1.8, 0, (dz / L) * 1.8).floored()
    const okFloor = b => !!b && b.boundingBox === 'block' && !/magma|lava|fire/.test(b.name)
    const empty = b => !!b && b.boundingBox === 'empty' && !/lava|fire/.test(b.name)
    if (!okFloor(bot.blockAt(c.offset(0, -1, 0))) || !empty(bot.blockAt(c)) || !empty(bot.blockAt(c.offset(0, 1, 0)))) return false
    const cliffBehind = !okFloor(bot.blockAt(c2.offset(0, -1, 0))) && !okFloor(bot.blockAt(c2.offset(0, -2, 0)))
    try { await bot.lookAt(B.blazeEye(e), true) } catch {}
    if (cliffBehind) bot.setControlState('sneak', true)
    bot.setControlState('back', true)
    try {
      await sleep(cliffBehind ? Math.min(ms, 180) : ms)
    } finally {
      bot.setControlState('back', false)
      if (cliffBehind) bot.setControlState('sneak', false)
    }
    const at = bot.entity.position
    if (((at.x - me.x) * dx + (at.z - me.z) * dz) / L <= 0.05) return false
    out.backsteps = (out.backsteps || 0) + 1
    return true
  }
  const saved = bot.pathfinder.movements
  bot.pathfinder.setMovements(B.fightMoves(session))
  // STANCE: в бою спрыгнуть на 3 (без урона) и прорубить ограду/кирпич, если иначе к ифриту не подойти — дорого, но не запрет
  // (bz15-s17-1 21.10: тело в 6 бл. от спавнера на 3 выше помоста, 773 «к ифриту» за 396 с без пути — maxDropDown 2, копать нельзя).
  if (stance) {
    const m = bot.pathfinder.movements; m.maxDropDown = 3; m.canDig = true; m.digCost = Math.max(m.digCost ?? 1, 6)
    // …и столбом/мостком к помосту, если тело внизу под троном (bz16-s19-1: в 12 бл. от трона на 9 ниже, гонялось за ифритами по земле).
    m.allow1by1towers = true; m.scafoldingBlocks = [...(saved?.scafoldingBlocks || [])]
    const sp = bot.registry.blocksByName.spawner; if (sp && m.blocksCantBreak) m.blocksCantBreak.add(sp.id)
  }
  // rests/foes/shieldMs — те же поля, что у holdSpawner: farmRods собирает из них итог (doctrine).
  const out: any = { mode: 'melee', melee: 0, hits: 0, approaches: 0, rests: [], foes: [], shieldMs: 0, arrows: 0, eats: 0, collects: 0,
    ...(process.env.ND_BLZ2_WALL !== '0' ? { walls: { tries: 0, placed: 0, shut: 0, open: 0 } } : {}) }
  const dead0 = dead.size
  const onHurt = e => { if (e && e.name === 'blaze') out.hits++ }
  bot.on('entityHurt', onHurt)
  let lastSwing = 0, swapAt = 0, goalAt = 0, seekAt = 0, phase = '', focus = null, jumpAt = 0, seenAt = gameClock.now(), hadFr = false
  const onHeld = () => { swapAt = gameClock.now() }
  bot.on('heldItemChanged', onHeld)
  // Разбор: время по фазам (с), пока действует FR и без неё — куда уходит зелье.
  let phaseAt = gameClock.now()
  const phaseTo = (s: string) => {
    if (s === phase) return
    const t = gameClock.now(), k = (B.hasEffect(bot, 'fire_resistance') ? 'fr:' : '') + (phase || 'начало')
    out.phaseS = out.phaseS || {}; out.phaseS[k] = Math.round(((out.phaseS[k] || 0) + (t - phaseAt) / 1000) * 10) / 10
    phaseAt = t; phase = s; setPhase(s)
  }
  // REFLEX: в прыжке ноги не управляют (уклониться нечем) — не прыгать за критом, пока заряжен видящий нас ифрит в 10 бл. (rx1-s16:
  // шары с 2–4 бл. попадали в прыжке-крите, onGround=false).
  const jumpOk = (blazes: any[]) => !reflexOn || !blazes.some(e => e.position.distanceTo(bot.entity.position) < 10 && radar.charged(e) && B.seesMe(bot, e))
  // Шаг рефлекса — на 1 бл. (ход за залп ≤ 1.2 бл.; проверка на 2 бл. на помосте трона закрывала почти все стороны: rx2-s15 stuck 20),
  // пол не глубже 4 (спрыгнуть с помоста — 1 урона против 9 от шара с огнём).
  // Проверка — по коробке тела 0.6 (все клетки, которые она займёт на 0.4 и 0.8 бл. хода, на уровне ног и головы): по одной клетке
  // центра тело упиралось краем в стену и стояло под шарами с нажатой клавишей (rx5-s16: x 73.3 шесть тиков, v = 0).
  const reflexStep = (ux: number, uz: number) => {
    const me = bot.entity.position, y = Math.floor(me.y + 0.01)
    for (const k of [0.4, 0.8]) {
      const cx = me.x + ux * k, cz = me.z + uz * k
      for (const x of new Set([Math.floor(cx - 0.3), Math.floor(cx + 0.3)])) for (const z of new Set([Math.floor(cz - 0.3), Math.floor(cz + 0.3)])) for (const dy of [0, 1]) {
        const b = bot.blockAt(new Vec3(x, y + dy, z))
        if (!b || b.boundingBox !== 'empty' || /lava|fire/.test(b.name)) return false
      }
    }
    const q = new Vec3(Math.floor(me.x + ux * 0.8), y, Math.floor(me.z + uz * 0.8))
    // Пол — не глубже 2 (спуск на 1): с высокого трона рефлекс сбрасывал тело вниз, и ифриты над головой были недосягаемы
    // (cv10-s15, −2642: трон в 9 бл. над землёй, 0 убийств за 1211 с на y62 при спавнере y70).
    for (let d = 1; d <= 2; d++) { const f = bot.blockAt(q.offset(0, -d, 0)); if (!f || /lava|fire|magma/.test(f.name)) return false; if (f.boundingBox === 'block') return true }
    return false
  }
  const reflex = reflexOn ? (require('./blaze/dodge') as typeof import('./blaze/dodge')).attachReflex(bot, radar, reflexStep, {
    fireImmune: () => B.hasEffect(bot, 'fire_resistance'),
    onStart: () => { stopWalk(); bot.setControlState('jump', false) },
    // Окно — с 0.5 с до первого шара (quietFor ≤ 500: телу набрать ход) и до конца залпа; в 10 бл. (rx7: шары с 2–4 бл. появлялись
    // уже в зазоре < 0 по всем сторонам — уйти можно только заранее).
    preempt: () => B.liveBlazes(bot, dead, 10).filter(e => radar.charged(e) && radar.quietFor(e) <= 500 && B.seesMe(bot, e))
      .sort((a, b) => feetDist(a) - feetDist(b))[0]?.position || null,
    near: () => B.liveBlazes(bot, dead, 4).filter(e => B.seesMe(bot, e) && !(underHit && eyeDy(e) >= 2.4)).map(e => e.position) }) : null
  const shieldTrace = process.env.ND_BLAZE_SHIELD_TRACE === '1' ? (require('./blaze/shield-trace') as typeof import('./blaze/shield-trace')).attachShieldTrace(bot, guard, radar, () => phase) : null
  const fr = () => B.hasEffect(bot, 'fire_resistance')
  // Цель хода — заново, только если сменилась клетка цели или ход стоит дольше 1.5 с: setGoal с той же целью сбрасывает путь и рвёт копку
  // (abT1c9-s19-1 21.10: «к спавнеру» раз в 0.8 с — 1304 сброса «goal_updated», путь с копкой длиной 1, 0 убийств за 20 мин в 17 бл.).
  const nav = process.env.ND_USE_NAV === '1' && /(?:^|:)the_nether$/.test(bot.game?.dimension)
  let steerKey = '', steerAt = 0
  const steer = async (x: number, y: number, z: number, r: number) => {
    const target = new Vec3(Math.floor(x), Math.floor(y), Math.floor(z))
    const t = gameClock.now()
    if (nav) {
      // Nav начинает маршрут с опоры. Ожидание приземления не является
      // отказом в поиске пути и не откладывает следующую попытку.
      if (bot.entity.onGround === false) return
      // Вернуть ход бою при смене контакта, в том числе посреди копки.
      // Пока под огнём, оцениваем обстановку после каждого шага.
      const here = bot.entity.position.floored()
      const key = `${here}→${target},${r}`
      if (key === steerKey && t - steerAt < 1500) return
      const hp = bot.health
      const threats = () => {
        const foes = B.liveBlazes(bot, dead, 16)
        const firing = !fr() && !!radar.shieldFrom?.(foes)
        const melee = foes.some(e => B.reachTo(bot, e) <= REACH && pick.canHit(bot, e))
        return { firing, melee, foes }
      }
      const start = threats()
      let checkedAt = t, changed = false
      const stopIf = () => {
        if (changed || reflex?.active() || bot.health < hp) return true
        const now = gameClock.now()
        if (now === checkedAt) return false
        checkedAt = now
        const current = threats()
        return changed = current.firing && !start.firing || current.melee && !start.melee ||
          current.foes.some(e => !start.foes.some(b => b.id === e.id))
      }
      const result = await B.walkNear(bot, ctl, target, r, Math.min(4000, deadline - t), {
        session, stopIf, afterStep: () => start.firing || start.melee
      })
      // Обрыв по появившейся угрозе и честное продвижение не портят следующую попытку.
      if (!result.ok && !stopIf() && here.equals(bot.entity.position.floored())) {
        steerKey = key; steerAt = gameClock.now()
      } else steerKey = ''
      if (reflex?.active()) reflex.reapply()
      return
    }
    const key = `${target},${r}`
    if (key === steerKey && (bot.pathfinder.isMoving() || t - steerAt < 1500)) return
    steerKey = key; steerAt = t
    try { bot.pathfinder.setGoal(new goals.GoalNear(target.x, target.y, target.z, r), true) } catch {}
  }
  const stopWalk = () => { steerKey = ''; try { bot.pathfinder.setGoal(null) } catch {} }
  const sword = async () => {
    const w = (require('./items') as typeof import('./items')).bestWeapon(bot)
    if (w && bot.heldItem?.name !== w.name) { try { await bot.equip(w, 'hand') } catch {} }
  }
  // W27 (w26-l2-blaze s1: 4/7 стержней → смерть от Zombified Piglin):
  // при наличии нейтрального zombified_piglin/piglin/enderman в зоне размаха меча (sweepRisk) берём топор (без sweep в 1.21.11);
  // если топора нет или нейтрал стоит прямо на луче удара — удар запрещён, чтобы никогда не агрить стаю зомби-пиглинов!
  const AXE_RANK = ['netherite_axe', 'diamond_axe', 'iron_axe', 'stone_axe', 'golden_axe', 'wooden_axe']
  const bestAxe = () => {
    const items = bot.inventory?.items ? bot.inventory.items() : []
    for (const nm of AXE_RANK) { const f = items.find((i: any) => i && i.name === nm); if (f) return f }
    return null
  }
  const hasSweepSafeWeapon = (e: any) => {
    if (typeof (B as any).neutralBlockingHit === 'function' && (B as any).neutralBlockingHit(bot, e)) return false
    if (!B.sweepRisk(bot, e)) return true
    return !!bestAxe()
  }
  const equipForTarget = async (e: any) => {
    if (B.sweepRisk(bot, e)) {
      const axe = bestAxe()
      if (axe && bot.heldItem?.name !== axe.name) { try { await bot.equip(axe, 'hand') } catch {} }
      return !!axe && /_axe$/.test(bot.heldItem?.name || '')
    }
    if (!isWeapon(bot.heldItem)) await sword()
    return true
  }
  const eyeDy = e => B.blazeEye(e).y - pick.eyeOf(bot).y
  const hp0 = () => bot.health ?? 0
  // ND_BLZ_CLIMB (blz 21.10, вкл. по умолчанию; =0 — выкл.): тело ниже помоста трона — наверх (столбом, прорубая ограду), а не бой снизу: SEEK2 доводит до трона,
  // но ноги на 4–18 бл. ниже спавнера (abU0-s18-2: y61 при спавнере y70 — 3 убийства за 270 с; abU1-s17-1: 7 убийств, 0 стержней —
  // падали на помост). Цель — клетка помоста: спавнер известен — пол шаблона MonsterThrone (ноги на sp.y в ±2 от спавнера при любом
  // повороте); не известен — пол под ифритом выше нас (ифриты отдыхают на помосте и мостах зала; floorUnder — не глубже 4).
  const climbOn = process.env.ND_BLZ_CLIMB !== '0' // вкл. по умолчанию с 05:53 (A/B UNDER: 10/24 против 4/19)
  let climb: any = null, spawnerLookAt = 0
  const chase = { id: null as any, at: 0, best: 0, skip: new Map<any, number>() }
  // ND_BLZ_FR_CLIMB=1 (blz 21.10, одно зелье): подъём на помост — без FR, зелье — на помосте (или ударили/горим, хп < 14): подъём под FR
  // съедал 25–53 с зелья до первого убийства (jA11/jA12-s17-1: подъём ×5/×14, первое убийство на 25-й/53-й с FR). Горение от шара
  // гасит автопилот тем же зельем (frSpendOk у трона) — худший случай как прежде.
  let hurtAt = 0, hp1 = bot.health ?? 20
  const onHealth = () => {
    const h = bot.health ?? 20
    if (h < hp1) {
      hurtAt = gameClock.now()
      // W30 (w29-l2-blaze s1: 20 dmg в «в укрытии»): при получении урона в «в укрытии» немедленно сбрасываем coverCell!
      if (phase === 'в укрытии') { out.coverAt = 0; out.coverCell = null }
      // Разбор REFLEX: урон, пока рефлекс ведёт ноги, и вне его — по фазам цикла.
      if (reflex) { const k = reflex.active() ? 'рефлекс' : phase || 'начало'; const m = (reflex.stats as any).hp ||= {}; m[k] = Math.round(((m[k] || 0) + hp1 - h) * 10) / 10 }
    }
    hp1 = h
  }
  bot.on('health', onHealth)
  const frClimb = process.env.ND_BLZ_FR_CLIMB === '1'
  const climbDefer = () => {
    if (!frClimb || fr() || B.frCount(bot) > 1 || hp0() < 14 || gameClock.now() - hurtAt < 3000) return false
    const me = bot.entity.position
    if (spawner) return !(Math.abs(me.y - spawner.y) <= 1.5 && flat(me, spawner) <= 5)
    // Спавнер не виден: ифриты висят выше нас на 3+ (середина их высот в 16 бл.) — трон над нами, подъём ещё впереди (nA12-s17-1: пол
    // под ифритом не нашёлся — FR выпита у подножия, подъём ×136 и падение, 1 убийство).
    const ys = B.liveBlazes(bot, dead, 16).map(e => e.position.y).sort((a, b) => a - b)
    if (ys.length && ys[Math.floor(ys.length / 2)] > me.y + 3) return true
    return !!climbCell(bot, null, B.liveBlazes(bot, dead, 24))
  }
  try {
    // Зелье огнестойкости в рюкзаке, а эффекта нет (bnf9 n39: «выпил», эффект так и не пришёл — шары и горение до смерти) —
    // выпить снова и дождаться эффекта до первого взмаха (смена предмета в руке обрывает питьё).
    // ND_BLAZE_FR_LATE=1: огнестойкость — когда бой есть (ифрит с лучом в 16 бл. или шар к нам), а не на старте навыка: bz06-s19-1 21.10 —
    // оба зелья ушли на вызов без убийств (ифриты за стенами), к бою — без FR.
    const frLate = process.env.ND_BLAZE_FR_LATE === '1'
    const fightOn = () => B.liveBlazes(bot, dead, 16).some(e => B.seesMe(bot, e)) || radar.incoming(gameClock.now()).length > 0
    for (let k = 0; k < 2 && !fr() && !ctl.aborted && (!frLate || fightOn()) && B.frSpendOk(bot, dead) && !climbDefer(); k++) {
      const d = await B.drinkFireResistance(bot)
      if (!/^выпил/.test(String(d))) {
        // W77: при временной занятости рук рефлексом или срыве взрывного зелья — короткая пауза и 2-я попытка, не уходя в бой без FR.
        if (/заняты рефлексом|взрывное не ушло/.test(String(d || '')) && k === 0) { await sleep(250); continue }
        break
      }
      for (let i = 0; i < 40 && !fr(); i++) await sleep(100)
      out.drinks = (out.drinks || 0) + 1
    }
    await sword()
    try { await guard.wear() } catch {}
    // W22 (w21-l2-blaze s1: 20 поставленных блоков заслона в шаге 2 → 239с в «к ифриту» за собственной стеной в шаге 3!):
    // помним клетки своих заслонов на bot._ndBlazeWalls между вызовами, чтобы в спокойное окно разбирать мешающий заслон.
    const ownWalls: Map<string, any> = bot._ndBlazeWalls instanceof Map ? bot._ndBlazeWalls : (bot._ndBlazeWalls = new Map())
    const recordOwnWall = (c: any) => {
      if (!c) return
      const p = typeof c.floored === 'function' ? c.floored() : c
      ownWalls.set(`${p.x},${p.y},${p.z}`, typeof p.clone === 'function' ? p.clone() : new Vec3(p.x, p.y, p.z))
      if (ownWalls.size > 64) { const first = ownWalls.keys().next().value; if (first) ownWalls.delete(first) }
    }
    const clearOwnWall = async (towardPos?: any): Promise<boolean> => {
      if (!ownWalls.size || !bot.entity?.onGround) return false
      const me = bot.entity.position, eye = pick.eyeOf(bot), minY = Math.floor(me.y)
      let bestKey: string | null = null, bestPos: any = null, bestScore = Infinity
      for (const [k, wp] of [...ownWalls.entries()]) {
        const b = bot.blockAt(wp)
        if (!b || b.boundingBox !== 'block' || /spawner|bedrock|chest|lava/.test(b.name)) { ownWalls.delete(k); continue }
        if (wp.y < minY) continue
        // W24 (w23-l2-blaze s1: 53.4с в «убираю заслон», s3: 11.9 dmg стоя на месте!):
        // без кирки не ломать булыжник рукой 10с — ломать свой заслон только если digTime <= 1500 мс (кирка или мягкий блок).
        let digMs = 0
        try {
          const T: typeof import('./tools') = require('./tools')
          if (typeof bot.digTime === 'function' && b.digTime) digMs = T.bestFor(bot, b).ms
        } catch {}
        if (digMs > 1500) continue
        const d = eye.distanceTo(wp.offset(0.5, 0.5, 0.5))
        if (d > 4.2) continue
        let align = 0
        if (towardPos) {
          const tx = towardPos.x - me.x, tz = towardPos.z - me.z, tL = Math.hypot(tx, tz) || 1
          const wx = wp.x + 0.5 - me.x, wz = wp.z + 0.5 - me.z, wL = Math.hypot(wx, wz) || 1
          const dot = (tx * wx + tz * wz) / (tL * wL)
          align = dot > 0 ? -dot * 2 : 1.5
        }
        const score = d + align
        if (score < bestScore) { bestScore = score; bestKey = k; bestPos = wp }
      }
      if (!bestPos || !bestKey) return false
      stopWalk()
      phaseTo('убираю заслон')
      const SL: typeof import('./sealed') = require('./sealed')
      const r = await SL.digCell(bot, bestPos, {
        interrupted: () => ctl.aborted || radar.incoming(gameClock.now()).length > 0 || B.liveBlazes(bot, dead, 6).some(e => feetDist(e) < 3.5)
      }).catch(() => 'err')
      if (r === 'ok' || r === 'air') {
        ownWalls.delete(bestKey)
        out.wallsCleared = (out.wallsCleared || 0) + 1
        await sword()
        return true
      }
      return false
    }
    // W20-2 + W22 (s2@37с, s4@22с): при самом старте боя без FR, если видимый ифрит вплотную (<= 4.5 бл.) — шаг назад,
    // а при любом видимом ифрите в <= 6 бл. или заряженном в <= 12 бл. — немедленный заслон на первом тике.
    if (!fr() && !ctl.aborted && bot.entity.onGround) {
      const startAll = B.liveBlazes(bot, dead, 12).filter(e => B.seesMe(bot, e))
      const startNear = startAll.filter(e => feetDist(e) <= 4.5).sort((a, b) => feetDist(a) - feetDist(b))[0]
      if (startNear) {
        if (await backstep(startNear, 280)) out.disengages = (out.disengages || 0) + 1
      }
      if (startNear || ((bot.health ?? 20) >= 12 && startAll.some(e => feetDist(e) <= 6 || radar.charged(e)))) {
        const W0: typeof import('./blaze/wall') = require('./blaze/wall')
        const scr0 = await W0.placeBlazeScreen(bot, ctl, B.liveBlazes(bot, dead, 16), { maxTargets: 2, timeoutMs: 450, charged: x => radar.charged(x), onPlaced: recordOwnWall })
        if (scr0.placed > 0) out.pitScreens = (out.pitScreens || 0) + scr0.placed
      }
    }
    // W26 (w25-l2-blaze s1/s3: 21 убийство, 20.6с/22.9с в «сбор», 0 поднятых стержней!):
    // помним временно недоступные id стержней (12с), чтобы один заблокированный стержень не зацикливал «сбор» на 20с
    // и бот сразу забирал остальные 4 стержня рядом (и разбирал свой заслон при тупике).
    const rodSkipUntil = new Map<any, number>()
    const activeRodSkips = (t: number) => {
      for (const [id, until] of rodSkipUntil) if (until <= t) rodSkipUntil.delete(id)
      return rodSkipUntil.size ? new Set(rodSkipUntil.keys()) : null
    }
    // Сторож цикла: ветка, вернувшаяся без таймера (только микрозадачи), крутит цикл, пакеты не читаются, игровые часы стоят — демон
    // висит (cl02-s19-1 21.10: «молчит 62 с», стек meleeCamp → knownEntities). Часы не сдвинулись за 20 оборотов — уступить тик.
    let spinAt = -1, spins = 0, renewOffUntil = 0
    // Разбор: секунды убийств от начала боя и окно FR (начало по часам глотка) — сколько FR ушло до первого убийства.
    const t0 = gameClock.now(); let deadSeen = dead.size
    out.killSec = []
    while (!ctl.aborted && (bot.health ?? 0) > 0) {
      const now = gameClock.now()
      if (dead.size > deadSeen) { for (; deadSeen < dead.size; deadSeen++) out.killSec.push(Math.round((now - t0) / 1000)) }
      if (bot._ndFrUntil && out.frSec == null && bot._ndFrUntil > now) out.frSec = Math.round((bot._ndFrUntil - 178000 - t0) / 1000)
      if (now === spinAt) { if (++spins >= 20) { spins = 0; out.spins = (out.spins || 0) + 1; await sleep(50); continue } } else { spinAt = now; spins = 0 }
      if (countOf(bot, 'blaze_rod') >= want) {
        // ND_BLZ_CLEAR_EXIT=1: набрал, а ифриты вплотную (в 5 бл.) — добить их здесь (до 45 с, под FR или при хп ≥ 12), а не уходить
        // спиной: выход штреком под ударами вплотную убивал (bzL1-s17-2: 7 стержней, 4 ифрита у трона, 20 → 0 на выходе).
        const near = process.env.ND_BLZ_CLEAR_EXIT === '1' ? B.liveBlazes(bot, dead, 6).filter(e => feetDist(e) < 5) : []
        if (!near.length || (out.clearUntil ??= now + 45000) < now || (!fr() && hp0() < 12)) { out.stopped = 'набрал'; break }
        out.clearing = Math.max(out.clearing || 0, near.length)
      }
      // Огнестойкость кончилась, но стержней уже хватает на очи — забираем их; если не хватает — продолжаем бой без FR (уклонение/укрытие/щит).
      if (stance && !fr() && hadFr && !B.drinkable?.(bot) && !dodge) {
        const enough = countOf(bot, 'blaze_rod') >= Math.ceil((Number(process.env.ND_EYES_NEED) || 12) / 2)
        if (enough) {
          out.stopped = 'набрал на очи — огнестойкость кончилась'
          out.enough = true
          break
        }
      }
      if (fr()) hadFr = true
      // Стержней на очи хватает, а хп < 10 — 7-й (запасной) не стоит риска: уйти (bzJ1-s17-1 21.10).
      // W18-4: если 6 стержней уже в рюкзаке, на полу рядом лежит 7-й стержень и мы МОЖЕМ отлечиться в яме (hp >= 7 + еда/сытость >= 18),
      // не рваться сразу в «под землю от трона» с ифритами в упор (w17c-l2-blaze s1: 6 стержней + 6 на полу, смерть на выходе),
      // а дать ветке 2 отлечиться за заслоном и забрать 7-й стержень!
      const rodsOnFloor = countOf(bot, 'blaze_rod') < want && B.droppedRods(bot, 12, { reachable: true }) > 0
      const canHealNow = (bot.food ?? 20) >= 18 || hasFoodInv()
      if (stance && countOf(bot, 'blaze_rod') >= Math.ceil((Number(process.env.ND_EYES_NEED) || 12) / 2) &&
          (hp0() < 7 || (hp0() < 10 && (!canHealNow || !rodsOnFloor)))) {
        out.stopped = 'набрал на очи — хп мало'; out.enough = true
        break
      }
      // STANCE: стержней на очи хватает, зелий нет, FR на исходе (< 30 с) — уйти под FR, а не после (bzC1-s17-3 21.10: стоп по концу
      // FR с 6 стержнями, закапывание на помосте под шарами 4 × 5 — смерть).
      if (stance && fr() && !B.drinkable?.(bot) && bot._ndFrUntil && bot._ndFrUntil - now < 30000 &&
          countOf(bot, 'blaze_rod') >= Math.ceil((Number(process.env.ND_EYES_NEED) || 12) / 2)) {
        out.stopped = 'набрал на очи — огнестойкость на исходе'; out.enough = true
        break
      }
      // Жёсткого обрыва с недобором стержней на исходе последнего FR нет (только если ND_BLZ_FR_HARD_GATE=1).
      if (process.env.ND_BLZ_FR_HARD_GATE === '1' && !dodge && stance && fr() && !B.drinkable?.(bot) && bot._ndFrUntil && bot._ndFrUntil - now < (process.env.ND_BLZ_ROD_SWEEP === '1' && B.droppedRods(bot, 16) > 0 ? 35000 : 25000)) {
        out.stopped = 'огнестойкость на исходе — ухожу под ней'; out.frExit = true
        break
      }
      if (now >= deadline) { out.stopped = 'время вышло'; break }
      // W127/s24: огонь под ногами пережил 102 удара. Пока выходим из него,
      // не даём тушению каждый тик перебивать поворот к соседней клетке.
      if (!fr() && bot.entity.onGround && /^(soul_)?fire$/.test(bot.blockAt(bot.entity.position)?.name)) {
        const feet = bot.entity.position.floored()
        const to = (require('./blaze/hold/survive') as typeof import('./blaze/hold/survive')).fireExitCell(bot, feet)
        if (to) {
          phaseTo('из огня')
          bot._ndSteppingOffFire = true
          try {
            await guard.raise(false)
            if (ctl.aborted) break
            await steer(to.x, to.y, to.z, 0)
            await sleep(400)
          } finally {
            delete bot._ndSteppingOffFire
            stopWalk()
          }
          if (ctl.aborted || !feet.equals(bot.entity.position.floored())) continue
        }
      }
      const hp = bot.health ?? 0
      const blazes = B.liveBlazes(bot, dead, 24)
      const others = skeletons ? knownEntities(bot, { radius: 24 }).filter(e => e && e.position && e.isValid !== false &&
        (OTHER_FOES.has(e.name) || e.name === 'stray') && pick.canHit(bot, e, { range: 24 })) :
        (Object.values(bot.entities) as any[]).filter(e => e && /^(wither_skeleton|magma_cube)$/.test(e.name) && e.position && e.isValid !== false &&
          feetDist(e) <= 24 && (B.seesMe(bot, e) || pick.canHit(bot, e, { range: 24 })))
      const archer = skeletons && others.filter(e => /^(skeleton|stray|wither_skeleton)$/.test(e.name) &&
        e.equipment?.[0]?.name === 'bow' && B.reachTo(bot, e) > REACH).sort((a,b) => B.reachTo(bot,a)-B.reachTo(bot,b))[0]
      // W19-2: приоритет заслона (screenCells) и лечебной ямы над превентивным рефлексом уклонения!
      // В w18-l2-blaze s1..s4 более половины всего урона (16–54 хп) шло в «рефлекс», пока preempt перехватывал тики и не давал
      // поставить 1-блочный заслон (0.15с) или выкопать лечебную яму при hp < 12 (s2 упал 20→0 с pits:[]!).
      // Если реальных шаров В ПОЛЁТЕ нет (incoming === 0), а пора ставить заслон или копать лечебную яму — отдаём тик им.
      const balls = radar.incoming(now)
      const flyingNow = balls.length > 0
      // Руки заняты блоком до прохождения опасной очереди. Ноги по-прежнему
      // могут увести тело в сторону, не сбрасывая пяти тиков подъёма щита.
      const source = guard.stats?.worn && !fr() && radar.shieldFrom?.(blazes, now, balls)
      if (source && !ctl.aborted) {
        try {
          await bot.lookAt(source, true)
          if (reflex?.active()) reflex.reapply()
          else stopWalk()
          if (await guard.raise(true)) {
            phaseTo('щит')
            await sleep(50)
            continue
          }
        } catch {}
      }
      // W30 (w29-l2-blaze s1..s4: 25–44 dmg в «рефлекс»): ставить 1-блочный заслон с первого тика заряда (quietFor <= 3100мс),
      // срывая залп до вылета первого шара!
      const wallPending = wallOn && !fr() && bot.entity.onGround && now >= wall.nextAt && fillerCount() >= 6 &&
        blazes.some(e => B.reachTo(bot, e) > REACH && feetDist(e) >= 2.3 && radar.charged(e) && radar.quietFor(e) <= (blazes.some(x => B.reachTo(bot, x) <= REACH) ? 1500 : 3100) && (wall.skip.get(e.id) ?? 0) <= now && B.seesMe(bot, e))
      const pitUrgent = process.env.ND_BLZ_PIT !== '0' && !fr() && hp < 14 && ((bot.food ?? 20) >= 18 || hasFoodInv()) &&
        now >= (out.pitOffUntil || 0) && !blazes.some(e => feetDist(e) < 2.3) && bot.entity.onGround
      // REFLEX + W22 + W23 + W29 (откат W28 minIncomingEta <= 480: остановка уклонения под летящим шаром ради placeBlockAt
      // дала 38–40 dmg в «рефлекс» в w28-l2-blaze s1/s4!): при летящем шаре уклоняемся ВСЕГДА, пока рефлекс не застрял!
      const reflexDir = reflex?.active() ? reflex.dir() : null
      const reflexStuck = !!reflex?.active() && (!reflexDir || (!reflexDir[0] && !reflexDir[1]))
      const pitCritical = pitUrgent && hp < 12
      // W51 + W52 (w50/w51-l25-ne-run s3: earlyFireCover дал первый честный килл ифрита и 4м боя без FR, но выход на hp=1
      // прямо в открытый refuge против 4 ифритов убил мгновенно!):
      // 1) поднимаем порог до hp <= 11 под огнём/уроном (hp <= 8 без огня), чтобы закрыться в boxRest с запасом хп;
      // 2) при hp <= 5 игнорируем boxOffUntil и НЕ выходим в открытый refuge на hp <= 3 под прямым огнём, пока есть блоки/еда!
      // W58 (w57-l25-ne-run s3@13.7м: в Mineflayer огонь лежит в bot.entity.isOnFire / metadata[0]&1, а НЕ в bot.isOnFire,
      // из-за чего fireBurnHold и earlyFireCover по огню были ВСЕГДА false и отдали горящего бота на hp=7 в escape_fire:DIED!):
      const isBurningNow = !!(bot.entity?.isOnFire || (bot.entity as any)?.onFire || (bot as any).isOnFire || (((bot.entity as any)?.metadata?.[0] ?? 0) & 0x01))
      const earlyFireCover = !fr() && (hp <= 8 || (hp <= 11 && (!!(bot as any).isOnFire || now - hurtAt < 3500))) &&
        (blazes.some(e => B.seesMe(bot, e)) || flyingNow || !!(bot as any).isOnFire)
      const earlyBurnCover = !fr() && hp <= 11 && isBurningNow
      // W167 (w166-l25-ne-run s3@12.8м): без FR фаербол (5) + горение (~5) сносят 10 хп за залп;
      // при горении под огнём/видящим ифритом уже с hp <= 13 ставим 2-блочный заслон + едим + укрываемся до 2-го залпа.
      const earlyNoFrBurnCover = !fr() && hp <= 13 && isBurningNow && (blazes.some(e => B.seesMe(bot, e)) || flyingNow)
      // W54 (w53-l25-ne-run s3@18.9м: у спавнера (85,77,12) вышел на hp5 прямо под Wither Skeleton → refuge:DIED за 0с!):
      // при иссушителе в 10 бл. и hp <= 11 сначала отступаем, ставим 2-блочную перемычку (witherLintelCells), закрываемся в boxRest
      // до hp >= 16 и НЕ выходим в открытый refuge на hp <= 6 при видимой угрозе!
      const earlyWitherNear = others.filter(e => e.name === 'wither_skeleton' && feetDist(e) <= 10).sort((a, b) => feetDist(a) - feetDist(b))[0] || null
      const earlyWitherCover = hp <= 11 && !!earlyWitherNear
      // W57 (w56-l25-ne-run s3@11м): на балконе спавнера ставим 2-блочную перемычку от иссушителя в <=7 бл. уже при hp<=16 (до 2 ударов + Wither II)!
      const earlyWitherBalcony = hp <= 16 && !!earlyWitherNear && feetDist(earlyWitherNear) <= 7 && now >= (out.witherLintelOffUntil || 0)
      // W71 (w70-l3-fullrun s1@35.5м на спавнере (-88,77,92): без FR с 1 курицей съел еду, потерял реген (food<18, hasFoodInv=false),
      // canBoxEarly/canScreenHeal/canRegenInPit/canHealMelee стали false → продолжал ближний бой до hp<=6, затем завис в hostileHoldLowHp без щита → was slain by Blaze!):
      // без FR и без остатка еды/регена при hp<=11 ставим заслон/шаг назад и чисто выходим (out.bail=true) с добытыми стержнями, пока хп ещё безопасно!
      const noRegenLowHpNoFr = !fr() && !hasFoodInv() && (bot.food ?? 20) < 18 && hp <= 11
      if (noRegenLowHpNoFr) {
        stopWalk(); bot.setControlState('jump', false)
        const closeB = blazes.filter(e => feetDist(e) < 3.8).sort((a, b) => feetDist(a) - feetDist(b))[0]
        if (closeB && bot.entity.onGround) await backstep(closeB, 300).catch(() => false)
        try {
          const Wnr: typeof import('./blaze/wall') = require('./blaze/wall')
          if (blazes.some(e => B.seesMe(bot, e))) await Wnr.placeBlazeScreen(bot, ctl, blazes, { maxTargets: 2, timeoutMs: 400, charged: x => radar.charged(x), onPlaced: recordOwnWall })
        } catch {}
        if (closeB && guard.stats?.worn) { try { await bot.lookAt(B.blazeEye(closeB), true); await guard.raise(true) } catch {} }
        out.stopped = `нет еды и регена без FR (хп ${Math.round(bot.health ?? hp)}) — ухожу за едой с добытым`
        out.bail = true
        break
      }
      // Еда занимает 32 тика. Разящий в упор скелет успевает ударить вновь через 20.
      // Сначала ближний бой и отход, пока между нами действительно не появится укрытие.
      const witherInReach = earlyWitherNear && B.reachTo(bot, earlyWitherNear) <= REACH && pick.canHit(bot, earlyWitherNear)
      if (!witherInReach && (earlyFireCover || earlyBurnCover || earlyNoFrBurnCover || earlyWitherCover || earlyWitherBalcony)) {
        stopWalk(); bot.setControlState('jump', false)
        try { await guard.raise(false) } catch {}
        if (earlyWitherNear) {
          if (feetDist(earlyWitherNear) < 3.5 && bot.entity.onGround) await backstep(earlyWitherNear, 340).catch(() => false)
          try {
            const Ww: typeof import('./blaze/wall') = require('./blaze/wall')
            const lintelE = Ww.witherLintelCells(p => bot.blockAt(p), bot.entity.position, earlyWitherNear.position)
            const { placeBlockAt }: typeof import('./build') = require('./build')
            for (const c of lintelE) {
              if (ctl.aborted) break
              const prE: any = await placeBlockAt(bot, c, { honest: true, timeoutMs: 400, ctl }).catch(() => ({ ok: false }))
              if (!prE?.ok) break
              if (!prE.already) out.witherLintels = (out.witherLintels || 0) + 1
            }
            out.witherLintelOffUntil = gameClock.now() + 2500
          } catch {}
        }
        try {
          const W: typeof import('./blaze/wall') = require('./blaze/wall')
          if (blazes.some(e => B.seesMe(bot, e))) {
            const scrE = await W.placeBlazeScreen(bot, ctl, blazes, { maxTargets: 2, timeoutMs: 400, charged: x => radar.charged(x), onPlaced: recordOwnWall })
            if (scrE.placed > 0) out.pitScreens = (out.pitScreens || 0) + scrE.placed
          }
        } catch {}
        // Заслон может закрыть только одну линию. У остальных проверим,
        // успеет ли бот доесть за 32 тика и снова поднять щит за 5 тиков.
        const safeToEat = () => !ctl.aborted && !radar.incoming(gameClock.now()).length &&
          !B.liveBlazes(bot, dead, 24).some(e => B.seesMe(bot, e) &&
            (feetDist(e) < 3.5 || !fr() && radar.quietFor(e) <= (32 + 5) * 50)) &&
          !others.some(e => feetDist(e) < 6 && pick.canHit(bot, e, { range: 6 }))
        if (hasFoodInv() && (bot.food ?? 20) < 20 && safeToEat()) { try { await actions.eat(session, {}); out.eats++ } catch {} }
        const boxHereKey = `${Math.floor(bot.entity.position.x)},${Math.floor(bot.entity.position.y)},${Math.floor(bot.entity.position.z)}`
        const boxBlockedHere = now < (out.boxOffUntil || 0) && out.lastBoxFailKey === boxHereKey
        // W190 (w189-l25 s3@24.1м: в огне без FR зашёл в 30с boxRest со снятым щитом и сгорел до hp=0!):
        // при активном горении без FR на <=12 хп с ифритом вплотную (<3.5 бл.) не снимаем щит ради коробки — сразу щит и bail;
        // на дистанции пробуем только 1 быструю попытку boxRest (maxAttempts:1, maxMs:12с) со строгим threat (-2 хп / ифрит <3.5 бл.).
        const burnMeleeCloseNoFr = !fr() && isBurningNow && (bot.health ?? hp) <= 12 && !earlyWitherNear && blazes.some(e => feetDist(e) < 3.5)
        const canBoxEarly = !burnMeleeCloseNoFr && ((bot.food ?? 20) >= 18 || hasFoodInv()) && fillerCount() >= 8 &&
          !boxBlockedHere && (now >= (out.boxOffUntil || 0) || (bot.health ?? hp) <= 8) && bot.entity.onGround &&
          !blazes.some(e => feetDist(e) < 2.0) && !others.some(e => feetDist(e) < 2.1)
        if (canBoxEarly) {
          phaseTo('коробка от огня')
          const hpPreBox = bot.health ?? hp
          const burnFastBox = !fr() && isBurningNow
          const boxThreat = burnFastBox
            ? () => (bot.health ?? 0) <= hpPreBox - 2 || B.liveBlazes(bot, dead, 24).some(e => feetDist(e) < 3.5)
            : null
          const brE: any = await B.boxRest(session, ctl, {
            toward: spawner,
            until: 16,
            maxMs: burnFastBox ? 12000 : 30000,
            ...(burnFastBox ? { maxAttempts: 1, threat: boxThreat } : {})
          }).catch(e => ({ rested: false, why: e.message }))
          out.rests.push({ rested: !!brE.rested, why: brE.why, hp: Math.round(bot.health ?? 0), earlyFireBox: true })
          if (!brE.rested) { out.boxOffUntil = gameClock.now() + 15000; out.lastBoxFailKey = boxHereKey }
          if ((bot.health ?? 0) >= 15) { out.lowHpHoldStreak = 0; await sword(); continue }
        }
        // W56 (w55-l25-ne-run s3@14.5м и s4@43.1м: placeBlazeScreen перекрывал луч ифрита, но при отказе 4-стенной коробки
        // на узком мосту бот сразу делал out.bail=true на hp=4..6 в огне → escape_fire:DIED / TACTICAL→Blaze!):
        // если луч ифритов перекрыт нашим 2-блочным заслоном и рядом нет ближнего врага — отлечиваемся прямо за заслоном до hp>=16!
        // W56 + W186 + W187 (w185-l25 s3@34.1м, w186-l25 s3@36.1м):
        // не заходим в стоячее лечение за заслоном при активном горении без FR на <=10.5 хп, и рвём цикл при любом падении хп!
        const canScreenHeal = (bot.health ?? hp) < 15 && !earlyWitherNear &&
          !(!fr() && isBurningNow && (bot.health ?? hp) <= 12) &&
          !blazes.some(e => B.seesMe(bot, e) || feetDist(e) < 3.0) &&
          ((bot.food ?? 20) >= 18 || hasFoodInv())
        if (canScreenHeal) {
          phaseTo('лечение за заслоном')
          const tScrHeal = gameClock.now()
          const hpScr0 = bot.health ?? hp
          while (!ctl.aborted && (bot.health ?? 0) > 0 && (bot.health ?? 0) < 15 && gameClock.now() - tScrHeal < 15000) {
            const burningScr = !!(bot.entity?.isOnFire || (bot.entity as any)?.onFire || (bot as any).isOnFire || (((bot.entity as any)?.metadata?.[0] ?? 0) & 0x01))
            if (!fr() && ((bot.health ?? 0) < hpScr0 || (burningScr && (bot.health ?? 0) <= 12))) break
            const bzNow = B.liveBlazes(bot, dead, 24)
            if (bzNow.some(e => feetDist(e) < 2.8) || others.some(e => e.name === 'wither_skeleton' && feetDist(e) < 6)) break
            if (bzNow.some(e => B.seesMe(bot, e))) {
              try {
                const Ws: typeof import('./blaze/wall') = require('./blaze/wall')
                await Ws.placeBlazeScreen(bot, ctl, bzNow, { maxTargets: 2, timeoutMs: 350, charged: x => radar.charged(x), onPlaced: recordOwnWall })
              } catch {}
            }
            if (!safeToEat()) break
            if (hasFoodInv() && (bot.food ?? 20) < 19) { try { await actions.eat(session, {}); out.eats++ } catch {} }
            if ((bot.food ?? 20) < 18 && !hasFoodInv()) break
            await sleep(300)
          }
          if ((bot.health ?? 0) >= 14) { await sword(); continue }
        }
        const curHp = bot.health ?? hp
        // Одна передача на выход. Вплотную ещё можно разорвать дистанцию,
        // но оставаться в горящей незакрытой клетке ради повторной стройки нельзя.
        const exposed = B.liveBlazes(bot, dead, 24).filter(e => B.seesMe(bot, e))
          .sort((a, b) => feetDist(a) - feetDist(b))
        const near = exposed[0]
        const burnExit = !fr() && isBurningNow && curHp <= 12 && !earlyWitherNear
        const pressured = curHp <= 6 && (near || earlyWitherNear) && (fillerCount() >= 4 || hasFoodInv())
        if (near && feetDist(near) < 3.5 && curHp <= 9 && bot.entity.onGround) {
          await backstep(near, 300).catch(() => false)
        }
        if (burnExit || pressured || curHp <= 7.5 && !earlyWitherNear) {
          const face = earlyWitherNear
            ? earlyWitherNear.position.offset(0, (earlyWitherNear.height || 2.4) * 0.8, 0)
            : near ? B.blazeEye(near) : null
          if (face && guard.stats?.worn) {
            try { await bot.lookAt(face, true); await guard.raise(true) } catch {}
          }
          if (!burnExit && pressured && !(out.lowHpHoldStreak > 0)) {
            out.lowHpHoldStreak = (out.lowHpHoldStreak || 0) + 1
            await sleep(150)
            continue
          }
          out.stopped = `хп критически мало${burnExit ? ' в огне' : ''}${fr() ? '' : ' без FR'} (${Math.round(curHp)}) — укрытие/отход`
          out.bail = true
          break
        }
        out.lowHpHoldStreak = 0
        // Пока бот ел или лечился за заслоном, изменились хп и обстановка.
        // Остальные решения этого оборота используют снимок до лечения.
        if (curHp !== hp) continue
      }
      if (reflex?.active() && (flyingNow ? (!reflexStuck || (!wallPending && !pitCritical)) : (!wallPending && !pitUrgent))) {
        phaseTo('уклонение')
        const reachable = [...blazes, ...others].filter(x => B.reachTo(bot, x) <= REACH && pick.canHit(bot, x) && hasSweepSafeWeapon(x)).sort((a, b) => B.reachTo(bot, a) - B.reachTo(bot, b))
        const e = reachable.find(x => x.name === 'wither_skeleton') || reachable.find(x => x.id === focus) || reachable[0]
        if (e && await equipForTarget(e) && gameClock.now() - Math.max(lastSwing, swapAt) >= (require('./pvp') as typeof import('./pvp')).cooldownMs(bot.heldItem)) {
          const aim = pick.aim(bot, e)
          if (aim?.point) {
            try {
              await guard.raise(false)
              await bot.lookAt(aim.point, true)
              reflex.reapply()
              bot.attack(e)
              focus = e.id
              lastSwing = gameClock.now()
              out.melee++
              out.dodgeHits = (out.dodgeHits || 0) + 1
            } catch {}
          }
        } else if (reflexStuck && guard.stats?.worn) {
          const threatB = blazes.filter(x => B.seesMe(bot, x)).sort((a, b) => feetDist(a) - feetDist(b))[0]
          if (threatB) { try { await bot.lookAt(B.blazeEye(threatB), true); await guard.raise(true) } catch {} }
        } else if (!e && process.env.ND_BLZ_REFLEX_SPRINT === '1') {
          // Бить некого — лицом по ходу: бег (×1.3, только вперёд) вместо шага вбок/назад (трассы pt2: разгон 0.05 → 0.14 за 5 т).
          const d = reflexDir
          if (d && (d[0] || d[1])) { try { await bot.look(Math.PI - Math.atan2(-d[0], d[1]), 0, true); reflex.reapply(); out.sprintTurns = (out.sprintTurns || 0) + 1 } catch {} }
        }
        await sleep(50)
        continue
      }
      // ND_BLZ2_WALL (blaze2 27.10): заслон вместо уклонения. Заряженный ифрит с лучом к глазам, чей первый шар через ≤ 2.5 с
      // (≤ 1.5 с, когда есть кого бить), — блок (с подпоркой) на луче глаз → глаз у тела: нет луча — нет выстрела, через 3 с цель забыта
      // (blaze/wall.ts). Рефлекс остаётся для шаров, уже летящих (A sr27-blz2: урон под рефлексом — больше половины всего).
      if (wallOn && !fr() && bot.entity.onGround && now >= wall.nextAt && fillerCount() >= 6) {
        const urgent = blazes.some(e => B.reachTo(bot, e) <= REACH) ? 1500 : 3100
        const shooter = blazes.filter(e => B.reachTo(bot, e) > REACH && feetDist(e) >= 2.3 && radar.charged(e) && radar.quietFor(e) <= urgent &&
          (wall.skip.get(e.id) ?? 0) <= now && B.seesMe(bot, e)).sort((a, b) => radar.quietFor(a) - radar.quietFor(b))[0]
        if (shooter) {
          stopWalk(); bot.setControlState('jump', false)
          phaseTo('заслон')
          const W: typeof import('./blaze/wall') = require('./blaze/wall')
          const build: typeof import('./build') = require('./build')
          const cells = W.screenCells(p => bot.blockAt(p), bot.entity.position, B.blazeEye(shooter))
          let placed = 0
          for (const c of cells) {
            const r: any = await build.placeBlockAt(bot, c, { honest: true, timeoutMs: 700, ctl }).catch(e => ({ ok: false, reason: e.message }))
            if (!r.ok) { out.walls.why = String(r.reason || '').slice(0, 60); break }
            if (!r.already) { placed++; recordOwnWall(c) }
          }
          out.walls.tries++; out.walls.placed += placed
          if (B.seesMe(bot, shooter)) { out.walls.open++; wall.skip.set(shooter.id, gameClock.now() + 1500) } else out.walls.shut++
          wall.nextAt = gameClock.now() + 150
          continue
        }
      }
      // Уклонение: ближайший по времени шар с прямой у тела — рывок бегом поперёк его хода (сторона с полом), на исходе — прыжок.
      if (dodge && !fr()) {
        const inc = radar.incoming(now).filter(b => b.eta <= 800 && b.dir).sort((a, b) => a.eta - b.eta)
        if (inc.length) {
          const d = inc[0].dir, L0 = Math.hypot(d.x, d.z) || 1
          let px = -d.z / L0, pz = d.x / L0
          if (out.dodgeSide < 0) { px = -px; pz = -pz }
          const side = safeStep(px, pz) ? 1 : safeStep(-px, -pz) ? -1 : 0
          if (side) {
            const ux = px * side, uz = pz * side, me = bot.entity.position
            stopWalk()
            try { await guard.raise(false) } catch {}
            phaseTo('уклонение')
            out.dodges = (out.dodges || 0) + 1
            out.dodgeSide = -(out.dodgeSide || 1) // следующий шар очереди целит в новую точку — в другую сторону
            try { await bot.lookAt(me.offset(ux * 4, 1.6, uz * 4), true) } catch {}
            bot.setControlState('sprint', true); bot.setControlState('forward', true)
            if (inc[0].eta < 450 && bot.entity.onGround) bot.setControlState('jump', true)
            await sleep(Math.max(200, Math.min(450, inc[0].eta + 120)))
            bot.setControlState('forward', false); bot.setControlState('sprint', false); bot.setControlState('jump', false)
            continue
          }
          out.dodgeStuck = (out.dodgeStuck || 0) + 1
        }
      }
      // ND_BLZ_CROWD_RUN=1 (blz 21.10, каменный меч без щита): под FR бьёт только ближний (6 раз в 20 тиков каждый, d² < 4), а ифрит
      // в воздухе летит ~1 бл/с — от толпы уйти шагом, бить по одному. Два и больше в 2.6 бл. (или один при хп ≤ 8) — отход на 5 от их
      // середины без взмахов (gA11-s17-1: 5 ифритов в 5.5 бл., три вплотную — 20 → 0 за 3 с в «сборе» и «мече»; шаг назад STANCE —
      // 0.3 бл., толпе мало; ветка FR_PICK стоит после «в досягаемости» и с ифритом рядом не срабатывает).
      if (crowdRun && fr() && bot.entity.onGround) {
        const near = blazes.filter(b => feetDist(b) < 2.6)
        if (near.length >= 2 || near.length >= 1 && hp <= 8) {
          const c = near.reduce((a, b) => a.plus(b.position), new (require('vec3').Vec3)(0, 0, 0)).scaled(1 / near.length)
          // Шагом от толпы лицом к ней (клавиши, не pathfinder: новая цель каждые 300 мс сбрасывала путь — тело стояло под ударами,
          // hC11-s18-1: 11.9 урона в «отходе»). Сзади пол без лавы и обрыва (крупный шаг ≤ 3 вниз) — назад, иначе вбок.
          const me = bot.entity.position, dx = me.x - c.x, dz = me.z - c.z, L = Math.hypot(dx, dz) || 1
          const okCell = (ux: number, uz: number) => {
            for (const k of [1, 2]) {
              const q = me.offset(ux * k, 0, uz * k).floored()
              const feet = bot.blockAt(q), head = bot.blockAt(q.offset(0, 1, 0))
              if (!feet || !head || feet.boundingBox !== 'empty' || head.boundingBox !== 'empty' || /lava|fire/.test(feet.name + head.name)) return false
              let floor = false
              for (let d = 1; d <= 3 && !floor; d++) { const f = bot.blockAt(q.offset(0, -d, 0)); if (f && /lava|fire|magma/.test(f.name)) return false; floor = !!f && f.boundingBox === 'block' }
              if (!floor) return false
            }
            return true
          }
          const back = okCell(dx / L, dz / L), left = !back && okCell(-dz / L, dx / L), right = !back && !left && okCell(dz / L, -dx / L)
          stopWalk()
          try { await guard.raise(false) } catch {}
          phaseTo('отход от толпы под FR')
          out.crowdRuns = (out.crowdRuns || 0) + 1
          if (back || left || right) {
            try { await bot.lookAt(c.offset(0, 1, 0), true) } catch {}
            const key = back ? 'back' : left ? 'left' : 'right'
            // Шагом до 1.2 с, пока у тела есть ифрит в 2.6 (по 0.35 с за раз толпа догоняла между шагами: pA03-s17-1 — 22 урона
            // в «отходе», 8 отходов, смерть).
            bot.setControlState(key, true)
            const t1 = gameClock.now()
            do { await sleep(100) } while (gameClock.now() - t1 < 1200 && B.liveBlazes(bot, dead, 6).some(b => feetDist(b) < 2.6) && !ctl.aborted)
            bot.setControlState(key, false)
            continue
          }
          out.crowdStuck = (out.crowdStuck || 0) + 1
        }
      }
      // 1. Ифрит в досягаемости — бить на откате (смена предмета обнуляет откат — Player.resetAttackStrengthTicker).
      // Иссушитель и магмовый куб у спавнера бьют вплотную (bnf4-5974-603: смерть от иссушителя, пока цикл бил только ифритов).
      // W27: ВСЕГДА (не только при reflexOn) защищать нейтралов (zombified_piglin): при sweepRisk бьём топором (без sweep) или не бьём!
      const inReach = [...blazes, ...others].filter(e => B.reachTo(bot, e) <= REACH && pick.canHit(bot, e) && hasSweepSafeWeapon(e)).sort((a, b) => B.reachTo(bot, a) - B.reachTo(bot, b))
      if (inReach.length) {
        stopWalk()
        // W18-4 + W20-2 + W23 (w22-l2-blaze s1 7 киллов → смерть от mob_attack:13.1 с pits:[]):
        // без FR при hp < 13 и возможности отлечиться (или hp < 9) — выходить из ближнего боя с шагом назад + заслоном,
        // а после 2+ циклов уходить в coverCell, чтобы не застревать в «заслон при отходе» на 5.7с (s2/s4).
        const canHealMelee = (bot.food ?? 20) >= 18 || hasFoodInv()
        const meleeReady = now - Math.max(lastSwing, swapAt) >= (require('./pvp') as typeof import('./pvp')).cooldownMs(bot.heldItem)
        // W71: без FR отходить из ближнего боя также при hp < 11 (даже без еды) или при 2+ ифритах вплотную (<3.2 бл.) на hp < 14!
        const crowdMeleeDanger = blazes.filter(e => feetDist(e) < 3.2).length >= 2 && hp < 14
        if (!fr() && ((hp < 13 && (canHealMelee || hp < 11)) || crowdMeleeDanger) && bot.entity.onGround && !others.some(x => x.name === 'wither_skeleton' && B.reachTo(bot, x) <= REACH)) {
          const threat = inReach.find(e => e.name === 'blaze') || inReach[0]
          if (hp >= 9 && meleeReady && feetDist(threat) < 2.2 && (out.disengageStreak || 0) >= 1 && hasSweepSafeWeapon(threat)) {
            if (await equipForTarget(threat)) {
              const aimK = pick.aim(bot, threat)
              if (aimK?.point) { try { await bot.lookAt(aimK.point, true); bot.attack(threat); lastSwing = gameClock.now(); out.melee++ } catch {} }
            }
          }
          const stepped = await backstep(threat, 300)
          if (stepped) {
            phaseTo('выход из ближнего боя')
            out.disengages = (out.disengages || 0) + 1
            out.disengageStreak = (out.disengageStreak || 0) + 1
          }
          if (!stepped || feetDist(threat) < 3.2) {
            const W: typeof import('./blaze/wall') = require('./blaze/wall')
            const scr = await W.placeBlazeScreen(bot, ctl, blazes, { maxTargets: 1, timeoutMs: 450, charged: x => radar.charged(x), onPlaced: recordOwnWall })
            if (scr.placed > 0) {
              out.pitScreens = (out.pitScreens || 0) + scr.placed
              phaseTo('заслон при отходе')
            }
          }
          if ((out.disengageStreak || 0) >= 2 && coverOn) {
            const C: typeof import('./blaze/cover') = require('./blaze/cover')
            const cv = C.coverCell(bot, blazes, { spawner, minSpawner: 0, charged: x => radar.charged(x) })
            if (cv && !bot.entity.position.floored().equals(cv.pos)) {
              out.coverCell = cv.pos; out.coverAt = gameClock.now()
              await steer(cv.pos.x, cv.pos.y, cv.pos.z, 0)
            }
          }
          // Заслон мог закрыть только одного стрелка. Если отход упёрся в стену,
          // проверяем остальных противников в досягаемости после установки блока.
          if (stepped || !inReach.some(e => pick.canHit(bot, e))) { await sleep(50); continue }
        }
        out.disengageStreak = 0
        // Бить одного до смерти (отбрасывание и смена цели размазывали урон: bn-5974-601 — 26 попаданий, 1 убийство).
        // Иссушитель в досягаемости — первым (удар 8 + иссушение, bnf6/bnf8 на −2642…: смерти от иссушителя при фокусе на ифрите).
        const e = inReach.find(x => x.name === 'wither_skeleton') || inReach.find(x => x.id === focus) || inReach[0]
        focus = e.id
        if (skeletons) guard.watch(e, REACH)
        // Меч (или топор при sweepRisk!) в руке перед взмахом: клатч прыжка-крита у края помоста ставит блок и оставляет в руке булыжник.
        if (!(await equipForTarget(e))) { await sleep(50); continue }
        const ready = now - Math.max(lastSwing, swapAt) >= (require('./pvp') as typeof import('./pvp')).cooldownMs(bot.heldItem)
        // Крит (Player.attack: падение, не на земле, не в воде/на лестнице, без слепоты) ×1.5: 9 вместо 6 — ифрит за 3 удара.
        // Прыжок за откат до готовности; удар — на спуске. Без опоры над головой (потолок гасит прыжок).
        const v = bot.entity.velocity, falling = !bot.entity.onGround && v.y < -0.08 && !bot.entity.isInWater
        // W17C-2: без FR не прыгать за критом, когда ифрит уже ближе 2.3 бл. (в воздухе нельзя сделать backstep → 6 урона вплотную, slot-2).
        const safeJumpCrit = !witherInReach && (fr() || !blazes.some(b => feetDist(b) < 2.3))
        if (!ready && safeJumpCrit && bot.entity.onGround && now - jumpAt > 500 && now - Math.max(lastSwing, swapAt) >= (require('./pvp') as typeof import('./pvp')).cooldownMs(bot.heldItem) - 350) {
          const head = bot.blockAt(bot.entity.position.offset(0, 2.2, 0))
          if ((!head || head.boundingBox === 'empty') && jumpOk(blazes)) { jumpAt = now; bot.setControlState('jump', true); gameClock.setTimeout(() => bot.setControlState('jump', false), 100) }
        }
        // STANCE + W17C-2 + W23: без FR между взмахами держать дистанцию >= 2.35 бл. при ЛЮБОМ хп (удар ифрита на d < 2.0,
        // w22-l2-blaze s1: 13.1 dmg mob_attack при 7 убийствах!), чтобы бить на REACH=2.95 без получения 6 dmg в ответ.
        const crowd = stance && bot.entity.onGround && now - jumpAt > 450 ? blazes.filter(b => feetDist(b) < 2.3).sort((a, b) => feetDist(a) - feetDist(b)) : []
        const tooCloseNoFr = !fr() && bot.entity.onGround && now - jumpAt > 450 ? blazes.filter(b => feetDist(b) < 2.35).sort((a, b) => feetDist(a) - feetDist(b))[0] : null
        if (!ready && crowd.length >= 2 && await backstep(crowd[0], 340)) {
          phaseTo('шаг назад от толпы')
          out.crowdSteps = (out.crowdSteps || 0) + 1
        } else if (tooCloseNoFr && !ready && await backstep(tooCloseNoFr, 280)) {
          phaseTo('шаг назад от ифрита')
        } else if (ready && (falling || bot.entity.onGround && now - jumpAt > 700)) {
          const aim = pick.aim(bot, e)
          if (aim?.point) {
            try { await guard.raise(false) } catch {}
            phaseTo('меч')
            try { await bot.lookAt(aim.point, true); bot.attack(e); lastSwing = gameClock.now(); out.melee++; if (falling) out.crits = (out.crits || 0) + 1 } catch {}
          }
        } else if (stance && !ready && bot.entity.onGround && now - jumpAt > 450 && blazes.some(b => feetDist(b) < (!fr() ? 2.4 : 2.1)) &&
          await backstep(blazes.filter(b => feetDist(b) < (!fr() ? 2.4 : 2.1)).sort((a, b) => feetDist(a) - feetDist(b))[0])) {
          phaseTo('шаг назад от ифрита')
        } else if (e.name === 'wither_skeleton' && !guard.stats?.worn && !ready && bot.entity.onGround && now - jumpAt > 450 && feetDist(e) < 2.7 &&
          await backstep(e, 320)) {
          // W21 (w20-l2-blaze s3@151с): без щита отступать между взмахами от скелета-иссушителя, не стоять вплотную под 8+Wither.
          phaseTo('шаг назад от иссушителя')
        // Иссушитель в досягаемости — щит между взмахами и под FR (удар 8 + иссушение, щит спереди гасит целиком; cl12/cn13-s19-1 21.10:
        // смерть от иссушителя у трона при полном хп и FR).
        } else if (!ready && (!fr() || hp < 12 || e.name === 'wither_skeleton') && !(bot.entity.onGround && now - jumpAt < 450)) {
          // Между взмахами — щит к ифриту и под огнестойкостью: удар вплотную (6, BlazeAttackGoal раз в 20 тиков) щит гасит спереди
          // (bnf3-6185-601: 3 убийства и смерть от ударов вплотную под FR). Поднят ≥5 тиков до удара (BlocksAttacks.blockDelay).
          try { await bot.lookAt(B.blazeEye(e), true); await guard.raise(true) } catch {}
        }
        await sleep(50)
        continue
      }
      // Скелет-лучник: не застывать со щитом навсегда — прикрыться от выстрела, затем сблизиться под щитом или уйти в укрытие.
      if (archer && guard.stats?.worn) {
        guard.watch(archer, REACH)
        const archerDist = B.reachTo(bot, archer)
        if (!out._archerHoldId || out._archerHoldId !== archer.id || now - (out._archerHoldAt || 0) > 4000) {
          out._archerHoldId = archer.id
          out._archerHoldAt = now
        }
        const heldMs = now - (out._archerHoldAt || now)
        try { await bot.lookAt(archer.position.offset(0, (archer.height || 1.99) * .85, 0), true); await guard.raise(true) } catch {}
        if (heldMs < 900) {
          stopWalk(); bot.setControlState('jump', false)
          phaseTo('щит: скелет-лучник')
        } else if (archerDist <= 14 && hp >= 10) {
          // Закрываем дистанцию к лучнику под щитом, чтобы добить мечом в ветке 1.
          phaseTo('к скелету под щитом')
          await steer(archer.position.x, archer.position.y, archer.position.z, 1)
        } else {
          // Далеко или мало хп — в ближайшее укрытие без луча.
          const C: typeof import('./blaze/cover') = require('./blaze/cover')
          const c = C.coverCell(bot, [archer, ...blazes], { spawner, minSpawner: 0 })
          if (c) { phaseTo('укрытие от лучника'); await steer(c.pos.x, c.pos.y, c.pos.z, 0) }
          else { stopWalk(); phaseTo('щит: скелет-лучник') }
        }
        await sleep(80); continue
      } else { out._archerHoldId = null }
      // 1б. Ифрит чуть выше досягаемости (до +1.2 по высоте, рядом по горизонтали) — прыжок: удар на спуске, он же крит.
      const overhead = blazes.find(e => pick.canHit(bot, e, { range: REACH + 1.2 }) && B.reachTo(bot, e) <= REACH + 1.2 && eyeDy(e) > 0.3)
      if (overhead && bot.entity.onGround && now - jumpAt > 450 && jumpOk(blazes) && now - Math.max(lastSwing, swapAt) >= (require('./pvp') as typeof import('./pvp')).cooldownMs(bot.heldItem) - 300) {
        stopWalk()
        focus = overhead.id
        try { await guard.raise(false); await bot.lookAt(B.blazeEye(overhead), true) } catch {}
        jumpAt = now; bot.setControlState('jump', true); gameClock.setTimeout(() => bot.setControlState('jump', false), 100)
        phaseTo('прыжок к ифриту')
        await sleep(50)
        continue
      }
      // Иссушитель/магмовый куб в 8/6 бл. — приоритетный наземный враг (тактика отдаёт управление blaze-melee!):
      // W21 (w20-l2-blaze s3@151с: смерть от Wither Skeleton 21 dmg без щита при hp=20): без щита или при hp < 14 / толпе —
      // сначала поставить 2-блочную перемычку (witherLintelCells, 0.2с — блокирует рост 2.4 бл.), иначе столб/яму (pitFrom),
      // а не бежать влоб на 1.5 бл. без щита!
      const groundFoes = others.filter(e => /^(wither_skeleton|magma_cube)$/.test(e.name) && feetDist(e) <= (e.name === 'wither_skeleton' ? 8 : 6))
        .sort((a, b) => (a.name === 'wither_skeleton' ? 0 : 1) - (b.name === 'wither_skeleton' ? 0 : 1) || feetDist(a) - feetDist(b))
      const groundFoe = groundFoes[0]
      if (groundFoe && B.reachTo(bot, groundFoe) > REACH) {
        const isWither = groundFoe.name === 'wither_skeleton'
        const manyWithers = groundFoes.filter(e => e.name === 'wither_skeleton').length >= 2
        const witherNeedsDefense = isWither && process.env.ND_WITHER_HIDE !== '0' && (!guard.stats?.worn || hp < 14 || manyWithers) && bot.entity.onGround
        if (witherNeedsDefense && now >= (out.witherLintelOffUntil || 0)) {
          const W: typeof import('./blaze/wall') = require('./blaze/wall')
          const lintel = W.witherLintelCells(p => bot.blockAt(p), bot.entity.position, groundFoe.position)
          if (lintel.length) {
            stopWalk()
            phaseTo('перемычка от иссушителя')
            const { placeBlockAt }: typeof import('./build') = require('./build')
            let placed = 0
            for (const c of lintel) {
              if (ctl.aborted) break
              const pr: any = await placeBlockAt(bot, c, { honest: true, timeoutMs: 450, ctl }).catch(() => ({ ok: false }))
              if (!pr?.ok) break
              if (!pr.already) placed++
            }
            out.witherLintelOffUntil = gameClock.now() + 2500
            if (placed > 0) {
              out.witherLintels = (out.witherLintels || 0) + placed
              await sword()
              await sleep(60)
              continue
            }
          }
        }
        // W33 (w32-l2-blaze s2@11s: 19.1 dmg за 2.5с в «яма от иссушителя»!): не копать яму под ногами, когда иссушитель
        // уже ближе 4.5 бл. или ифрит в < 4 бл. — вместо суицидальной копки вниз встречаем лицом со щитом/мечом.
        const safeWitherPit = feetDist(groundFoe) >= 4.5 && !blazes.some(b => feetDist(b) < 4)
        if (witherNeedsDefense && safeWitherPit && now >= (out.witherPitOffUntil || 0)) {
          stopWalk()
          phaseTo('яма от иссушителя')
          const okPit = await (require('./blaze/post') as typeof import('./blaze/post')).pitFrom(session, ctl, out, groundFoe).catch(() => false)
          if (!okPit) out.witherPitOffUntil = gameClock.now() + 8000
          await sword()
          continue
        }
        // Встречаем иссушителя/куб магмы лицом со щитом и выходим на дистанцию удара мечом (не убегаем спиной к ифриту).
        phaseTo(isWither ? 'бой: иссушитель' : 'бой: магмовый куб')
        out.groundEngages = (out.groundEngages || 0) + 1
        try {
          await bot.lookAt(groundFoe.position.offset(0, (groundFoe.height || 1.8) * 0.8, 0), true)
          if (guard.stats?.worn) await guard.raise(true)
        } catch {}
        await steer(groundFoe.position.x, groundFoe.position.y, groundFoe.position.z, isWither && !guard.stats?.worn ? 2.3 : 1.5)
        await sleep(80)
        continue
      }
      const close = blazes.some(e => e.position.distanceTo(bot.entity.position) < 4) || !!groundFoe
      // 1в. Огнестойкость кончилась (3 мин на зелье), а зелья ещё есть — допить, пока вплотную никого (bnfa-7564-662: 7 стержней,
      // эффект кончился на 6-й минуте боя — сгорел и потерял стержни).
      // Продлить заранее: за 15 с до конца выпитой огнестойкости (bnfc-7564-684: сгорел на 200-й с, на исходе первого зелья).
      const frEnding = !!bot._ndFrUntil && bot._ndFrUntil - now < (stance ? 25000 : 15000)
      // STANCE: продление под действующей FR — и при ифритах в 2–4 бл. (шары и огонь не жгут, ближний — только с 2): на помосте
      // ифриты вплотную всегда, и «!close» не давал продлить — FR кончалась посреди боя, а питьё под шарами рвали щит/клатч/еда
      // (cm11-s19-1 21.10: 5 стержней, второе зелье «выпито» без расхода, смерть).
      const renewClear = stance && fr() && frEnding && !groundFoe && !blazes.some(e => feetDist(e) < 2.2)
      // W77: если FR ещё не активен (!fr()), но зелье/взрывное есть в сумке и никто не в ближнем ударе (<2.2 бл.),
      // пьём/кидаем FR сразу, не откладывая из-за ифрита в 2.3..4 бл.
      const initialFrClear = !fr() && !groundFoe && !blazes.some(e => feetDist(e) < 2.2)
      if ((!fr() || frEnding && now >= renewOffUntil) && (!close || renewClear || initialFrClear) && B.drinkable?.(bot) && (!frLate || fightOn()) && (fr() || B.frSpendOk(bot, dead) && !climbDefer())) {
        stopWalk()
        try { await guard.raise(false) } catch {}
        phaseTo('огнестойкость')
        const until0 = bot._ndFrUntil
        await B.drinkFireResistance(bot, { renew: frEnding })
        // Продление не вышло (зелье не выпито, срок не сдвинулся) — не повторять 5 с: иначе ветка без ожидания крутит цикл.
        if (frEnding && bot._ndFrUntil === until0) { renewOffUntil = now + 5000; await sleep(100) }
        for (let i = 0; i < 40 && !fr(); i++) await sleep(100)
        out.drinks = (out.drinks || 0) + 1
        continue
      }
      // 2а. ND_BLAZE_FR_PICK=1, под огнестойкостью и мало хп: бьёт только ближний удар (d² < 4 с лучом), шары не жгут — отойти от
      // ифритов на 5 бл. и отлечиться (поесть при сытости < 20), а не стоять под ударами (bf09 21.10: под FR 10–14 убийств, смерть от
      // ближнего 30–35 хп за сцену).
      if (process.env.ND_BLAZE_FR_PICK !== '0' && fr() && hp < 8) {
        const near = blazes.slice().sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))[0]
        out.frBackoffs = (out.frBackoffs || 0) + 1
        // Иссушитель идёт следом с той же скоростью — не уйти: щит к нему (ближний спереди гасится целиком), удар — шагом 1, когда дойдёт.
        if (groundFoe) {
          stopWalk()
          phaseTo('щит: иссушитель')
          try { await bot.lookAt(groundFoe.position.offset(0, (groundFoe.height || 1.5) * 0.85, 0), true); await guard.raise(true) } catch {}
          await sleep(100)
          continue
        }
        phaseTo('отход под FR')
        if (near && near.position.distanceTo(bot.entity.position) < 5) {
          if (nav) await backstep(near, 300)
          else { try { bot.pathfinder.setGoal(new goals.GoalInvert(new goals.GoalNear(near.position.x, near.position.y, near.position.z, 5)), true) } catch {} }
          await sleep(400)
          continue
        }
        stopWalk()
        if ((bot.food ?? 20) < 20) { try { await actions.eat(session, {}); out.eats++ } catch {} }
        await sleep(400)
        continue
      }
      // 2. Без огнестойкости и мало хп, вплотную никого — отлёжка в коробке (поесть, отлечиться) и назад.
      // ND_BLZ_PIT=1: без FR и хп < 10 — яма с крышкой на месте (post.digInPlace: 3 вниз, крышка над головой; ~2 с копки), там еда и
      // регенерация до 18 (не дольше 60 с), потом крышку снять и столбом наверх. В укрытии/коробке под шарами огонь и залпы добивали
      // (cv13: смерть «сгорел» с уроном под рефлексом 33–40 — отлечиться было негде).
      // W17C-1: лечебная яма без FR — с hp < 12 (раньше 10 — без брони поздно, slot-3 сгорел) И ТОЛЬКО если есть чем регениться
      // (food >= 18 или еда в рюкзаке: при 0 еды и food < 18 яма не лечит вообще — w17b-l2-blaze slot-4 выкопал 40+ пустых ям за 980с!).
      const canRegenInPit = (bot.food ?? 20) >= 18 || hasFoodInv()
      const hereF = bot.entity.position.floored()
      const badPitNear = ((out.badPitSpots || []) as Array<{ x: number, y: number, z: number, until: number }>)
        .some(s => s.until > now && Math.hypot(s.x - hereF.x, s.z - hereF.z) <= 4.5 && Math.abs(s.y - hereF.y) <= 2)
      // W42 (w41-l25-ne-run s3@17.5м: бой без FR и без щита на открытом мосту → смерть за 68с с 0 убийств):
      // при критическом hp без FR (<= 4.5 или <= 6.5, когда и яма, и коробка на откате) немедленно выходить из боя
      // в rodsLeave (укрытие/отход), а не догорать до 0 хп!
      if (!fr() && (hp <= 4.5 || (hp <= 6.5 && (badPitNear || now < (out.pitOffUntil || 0)) && now < (out.boxOffUntil || 0)))) {
        stopWalk()
        out.stopped = `хп критически мало (${Math.round(hp)}) — ухожу лечиться`
        out.bail = true
        break
      }
      // W45 (w44-l25-ne-run s3@43.1м: bail на hp=4 в огне → сгорел в refuge на hp=3→0 до постановки блока!):
      // горение от шара ифрита снимает ~5 HP, поэтому без FR при горении/недавнем уроне уходим уже на hp <= 8.5,
      // предварительно ставя заслон и доедая до фулл-еды, чтобы пережить огонь и дотянуть до refuge.
      const fireDangerBail = !fr() && (!!(bot as any).isOnFire || now - hurtAt < 3500) && hp <= 8.5 &&
        (badPitNear || now < (out.pitOffUntil || 0) || blazes.filter(e => B.seesMe(bot, e)).length >= 2)
      const fireDangerBailActive = fireDangerBail || (!fr() && isBurningNow && hp <= 8.5 &&
        (badPitNear || now < (out.pitOffUntil || 0) || blazes.filter(e => B.seesMe(bot, e)).length >= 2))
      if (fireDangerBailActive) {
        stopWalk()
        try { await guard.raise(false) } catch {}
        try {
          const W: typeof import('./blaze/wall') = require('./blaze/wall')
          if (blazes.some(e => B.seesMe(bot, e))) await W.placeBlazeScreen(bot, ctl, blazes, { maxTargets: 2, timeoutMs: 400, charged: x => radar.charged(x), onPlaced: recordOwnWall })
        } catch {}
        if (hasFoodInv() && (bot.food ?? 20) < 20) { try { await actions.eat(session, {}); out.eats++ } catch {} }
        if (fr() || (bot.health ?? hp) > 8.5) continue
        out.stopped = `хп мало в огне без FR (${Math.round(bot.health ?? hp)}) — ухожу лечиться`
        out.bail = true
        break
      }
      // W23 (w22-l2-blaze s1: 7 киллов за 160с, но pits:[] и смерть): без FR начинать лечебную яму уже с hp < 14 (буфер 11–13 хп
      // вместо поздних < 12, когда 1 фаербол + 1 ближний добивают до копки ямы!).
      if (process.env.ND_BLZ_PIT !== '0' && !fr() && hp < 14 && canRegenInPit && now >= (out.pitOffUntil || 0) && !badPitNear && !blazes.some(e => feetDist(e) < 2.3) && !groundFoe && bot.entity.onGround) {
        stopWalk()
        // W18-4 + W20-2: перед копкой ямы (3–4с уязвимости) закрыть луч к ближайшему/заряженному ифриту 1–2 блоками screenCells.
        // Если после заслона заряженный или ближний (< 6 бл.) ифрит ВСЁ ЕЩЁ видит нас (w19-l2-blaze s4: 14.9 dmg в «яма: копка»!) —
        // НЕ копать яму под открытым залпом: сразу отступить в coverCell (коридор/за стену)!
        const W: typeof import('./blaze/wall') = require('./blaze/wall')
        let scrPit = { tries: 0, placed: 0, shut: 0 }
        if (blazes.some(e => B.seesMe(bot, e))) {
          phaseTo('яма: заслон')
          scrPit = await W.placeBlazeScreen(bot, ctl, blazes, { maxTargets: 2, timeoutMs: 500, charged: x => radar.charged(x), onPlaced: recordOwnWall })
          if (scrPit.placed > 0) out.pitScreens = (out.pitScreens || 0) + scrPit.placed
        }
        const stillExposedForPit = scrPit.shut === 0 && blazes.some(e => B.seesMe(bot, e) && (radar.charged(e) || feetDist(e) < 6))
        if (stillExposedForPit) {
          out.pitOffUntil = gameClock.now() + 4000
          out.pitSkippedExposed = (out.pitSkippedExposed || 0) + 1
          const C: typeof import('./blaze/cover') = require('./blaze/cover')
          const allCover = [...B.liveBlazes(bot, dead, 32), ...others.filter(e => /^(skeleton|stray)$/.test(e.name))]
          const cv = C.coverCell(bot, allCover, { spawner, minSpawner: 0, charged: e => radar.charged(e) })
          if (cv && !bot.entity.position.floored().equals(cv.pos)) {
            out.coverCell = cv.pos; out.coverAt = gameClock.now()
            phaseTo('в укрытие вместо открытой ямы')
            await steer(cv.pos.x, cv.pos.y, cv.pos.z, 0)
          }
          await sword()
          await sleep(100)
          continue
        }
        phaseTo('яма: копка')
        const t1 = gameClock.now(), hp1 = hp
        const r: any = await B.digInNear(bot, ctl, 6, { skipScreen: true }).catch(e => ({ ok: false, why: e.message }))
        const rec: any = { ok: !!r.ok, why: r.why, sealed: r.sealed, hp0: Math.round(hp1) }
        if (r.ok) {
          phaseTo('яма: лечение')
          const tr = gameClock.now()
          while (!ctl.aborted && (bot.health ?? 0) > 0 && (bot.health ?? 0) < 18 && gameClock.now() - tr < 60000) {
            if ((bot.food ?? 20) < 20 && (bot.health ?? 20) < 18 && hasFoodInv()) { try { await actions.eat(session, {}); out.eats++ } catch {} }
            await sleep(500)
            if ((bot.food ?? 20) < 18 && !hasFoodInv()) break
          }
          rec.hp1 = Math.round(bot.health ?? 0)
          phaseTo('яма: выход')
          const SL: typeof import('./sealed') = require('./sealed')
          const top = bot.entity.position.floored().offset(0, 2, 0)
          try { if (bot.blockAt(top)?.boundingBox === 'block') await SL.digCell(bot, top) } catch {}
          const up = await (require('./build') as typeof import('./build')).towerUp(bot, ctl, r.depth || 3, { sneak: true }).catch(e => ({ ok: false, reason: e.message }))
          rec.up = !!(up && up.ok)
        } else {
          // W20-2 + W25 (w24-l2-blaze s1: 4× «лава/пусто у ямы» / «под ногами: air» на тонком мосту): запомнить непригодный
          // участок моста в радиусе 4.5 бл. на 60с и считать bridgePitFails, чтобы быстрее отлечиваться в укрытии.
          if (/лава\/пусто|пол на|под ногами/.test(String(r.why || ''))) {
            out.bridgePitFails = (out.bridgePitFails || 0) + 1
            ;(out.badPitSpots ||= []).push({ x: hereF.x, y: hereF.y, z: hereF.z, until: gameClock.now() + 60000 })
            if ((out.badPitSpots as any[]).length > 16) (out.badPitSpots as any[]).shift()
          }
          // W18-4 + W31 (w30-l2-blaze s1 4/5 и s4 2/2 отказов ямы «лава/пусто у ямы» / «под ногами: cave_air» на тонком мосту):
          // если яма не встаёт на тонком мосту и укрытия нет (или уже >= 2 отказов моста) при hp < 13 — закрыться в коробку
          // на полу моста (boxRest до 18 HP), вместо того чтобы оставаться на 11 HP до TACTICAL/смерти!
          const thinBridgeFail = /лава\/пусто|пол на|под ногами/.test(String(r.why || ''))
          const scrFail = await W.placeBlazeScreen(bot, ctl, blazes, { maxTargets: 2, timeoutMs: 500, charged: x => radar.charged(x), onPlaced: recordOwnWall })
          if (scrFail.placed > 0) out.pitFailScreens = (out.pitFailScreens || 0) + scrFail.placed
          const C: typeof import('./blaze/cover') = require('./blaze/cover')
          const allCover = [...B.liveBlazes(bot, dead, 32), ...others.filter(e => /^(skeleton|stray)$/.test(e.name))]
          const cv = C.coverCell(bot, allCover, { spawner, minSpawner: 0, charged: e => radar.charged(e) })
          if (thinBridgeFail && hp < 14.5 && canRegenInPit && fillerCount() >= 8 && now >= (out.boxOffUntil || 0) &&
              !blazes.some(e => feetDist(e) < 2.6) && !groundFoe && (!cv || (out.bridgePitFails || 0) >= 2)) {
            phaseTo('коробка на мосту')
            const br = await B.boxRest(session, ctl, { toward: spawner, until: 18, maxMs: 35000 }).catch(e => ({ rested: false, why: e.message }))
            out.rests.push({ rested: !!br.rested, why: br.why, hp: Math.round(bot.health ?? 0), bridgeFallback: true })
            if (!br.rested) out.boxOffUntil = gameClock.now() + 45000
            rec.ok = !!br.rested
            rec.hp1 = Math.round(bot.health ?? 0)
            rec.boxFallback = true
          } else if (cv && !bot.entity.position.floored().equals(cv.pos)) {
            out.coverCell = cv.pos; out.coverAt = gameClock.now()
            phaseTo('в укрытие после отказа ямы')
            await steer(cv.pos.x, cv.pos.y, cv.pos.z, 0)
          } else if (scrFail.placed === 0 && blazes.some(e => B.seesMe(bot, e))) {
            // W19-2: на 1-блочном краю моста (s4: «не к чему прислонить блок» + «лава/пусто у ямы» + coverCell=null) —
            // шагнуть на 2 бл. от ближайшего видимого ифрита (к центру помоста/опоре), где встаёт заслон и укрытие.
            const nearB = blazes.filter(e => B.seesMe(bot, e)).sort((a, b) => feetDist(a) - feetDist(b))[0]
            if (nearB) {
              const me = bot.entity.position, dx = me.x - nearB.position.x, dz = me.z - nearB.position.z, L = Math.hypot(dx, dz) || 1
              const away = spawner && me.distanceTo(spawner) > 3 ? spawner : me.offset(dx / L * 2.5, 0, dz / L * 2.5).floored()
              // W42 (w41-l25-ne-run s3: падение с y=66 на y=59 при шаге назад с моста): проверяем, что под away есть твёрдый пол (dy=-1..-2), а не обрыв.
              const awayHasFloor = [1, 2].some(d => {
                const fb = bot.blockAt(away.offset(0, -d, 0))
                return !!fb && fb.boundingBox === 'block' && !/lava|fire|magma/.test(fb.name)
              })
              if (awayHasFloor) {
                phaseTo('с края моста после отказа ямы')
                await steer(away.x, away.y, away.z, 1)
              }
            }
          } else if (hasFoodInv() && (bot.food ?? 20) < 20 && !blazes.some(e => feetDist(e) < 2.6 && B.seesMe(bot, e))) {
            phaseTo('еда за заслоном')
            try { await actions.eat(session, {}); out.eats++ } catch {}
          }
        }
        rec.s = Math.round((gameClock.now() - t1) / 1000)
        // Не вышло либо 0 восстановления ХП (кончилась еда) — кулдаун 10с/30с, чтобы не копать ямы в бесконечном цикле.
        if (!rec.ok) out.pitOffUntil = gameClock.now() + 10000
        else if ((rec.hp1 ?? hp1) <= hp1 + 0.5) out.pitOffUntil = gameClock.now() + 30000
        ;(out.pits ||= []).push(rec)
        if ((out.pits as any[]).length > 20) (out.pits as any[]).shift()
        await sword()
        continue
      }
      // COVER + W32 (w31-l25-ne-run slot-3@32m: hp 9 → TACTICAL → refuge:NO_BLOCKS → flee:DIED!):
      // если без FR хп упало <= 10 (или < 9 без coverOn), а яма на кулдауне/тонком мосту, и есть >= 8 блоков и еда —
      // немедленно закрыться в коробку на месте (boxRest до 18 HP), не доводя до открытого TACTICAL/flee!
      const urgentBoxHeal = !fr() && !close && !groundFoe && bot.entity.onGround && canRegenInPit &&
        fillerCount() >= 8 && now >= (out.boxOffUntil || 0) && (hp <= 10 || (!coverOn && hp < 9))
      if ((!fr() && hp < 9 && !close && !coverOn) || urgentBoxHeal) {
        stopWalk()
        try { await guard.raise(false) } catch {}
        phaseTo('отлёжка')
        const r = await B.boxRest(session, ctl, { toward: spawner, until: 18, maxMs: 45000 })
        out.rests.push({ rested: !!r.rested, why: r.why, hp: Math.round(bot.health ?? 0) })
        if (!r.rested) out.boxOffUntil = gameClock.now() + 45000
        if (!r.rested && !coverOn && (bot.health ?? 0) < 7) { out.stopped = `хп ${Math.round(bot.health ?? 0)}, отлёжка не вышла: ${r.why || '?'}`; out.bail = true; break }
        await sword()
        continue
      }
      // 3. Поесть, пока вплотную никого (W17C-1: только если еда реально есть в рюкзаке! Без проверки — 275с цикл «еда» в slot-4 шаг 3).
      if ((bot.food ?? 20) < 17 && !close && hasFoodInv() && now >= (out.eatOffUntil || 0)) {
        stopWalk()
        try { await guard.raise(false) } catch {}
        phaseTo('еда')
        const foodBefore = bot.food ?? 20
        try { await actions.eat(session, {}); out.eats++ } catch {}
        if ((bot.food ?? 20) <= foodBefore) out.eatOffUntil = gameClock.now() + 5000
        await sword()
        continue
      }
      // 4. Стержни на полу рядом, вплотную никого.
      // W17C-2 + W23 (w22-l2-blaze s1: 4 dmg в «сбор» на низком хп): дальний сбор (4.5..12 бл.) без FR — только при hp >= 14 и без ифрита в 3.5 бл.
      // W25 + W26 (w25-l2-blaze s1/s3: 21 убийство, 5 стержней лежат рядом, 0 поднято):
      // передаём skipIds/onFail (12с кулдаун на реально недостижимый id, не голодая остальные 4 стержня!),
      // внутри collectRods рвём только на летящий шар / ближнего ифрита / залп <700мс (не на пассивный reflex.preempt за 1.5с!),
      // а при нулевом сдвиге разбираем свой заслон clearOwnWall.
      const rodSkips = activeRodSkips(now)
      const pickupFireSafe = fr() || (hp >= 14 && !blazes.some(e => feetDist(e) < 3.5) && !blazes.some(e => radar.charged(e) && B.seesMe(bot, e) && radar.quietFor(e) < 2000))
      const pickupClear = pickupFireSafe && (fr() ? !blazes.some(e => process.env.ND_BLAZE_FR_PICK === '1' || stance ? e.position.distanceTo(bot.entity.position) < (stance ? 2.2 : 2.5) : B.reachTo(bot, e) <= REACH + 0.5) : reflexOn ? !groundFoe && !blazes.some(e => feetDist(e) < 2.3) : !close)
      const closeRodSafe = !fr() && hp >= 10 && !groundFoe && !blazes.some(e => feetDist(e) < 2.5) &&
        !blazes.some(e => radar.charged(e) && B.seesMe(bot, e) && radar.quietFor(e) < 2000)
      const closeRodRadius = hp >= 13 ? 6.5 : 4.5
      const closeRodReady = !pickupClear && closeRodSafe && B.droppedRods(bot, closeRodRadius, { reachable: true, skipIds: rodSkips }) > 0
      // W33 (w32-l2-blaze s1: 6 убийств, 0/3 подобранных стержней рядом из-за непрерывного quietFor < 2000 дальнего ифрита!):
      // сверхбыстрый подбор стержня прямо у ног (<= 3.5 бл., 1.2с): ближний заряженный ифрит (<= 10 бл.) строго блокирует < 2000мс (W17C-2),
      // а дальний (> 10 бл.) — только < 700мс (пока нет шара в полёте и ближнего ифрита < 2.2 бл.).
      const microRodSafe = !fr() && hp >= 11 && !groundFoe && !blazes.some(e => feetDist(e) < 2.2) &&
        !radar.incoming(now).length &&
        !blazes.some(e => radar.charged(e) && B.seesMe(bot, e) && radar.quietFor(e) < (feetDist(e) <= 10 ? 2000 : 700))
      const microRodReady = !pickupClear && !closeRodReady && microRodSafe && B.droppedRods(bot, 3.5, { reachable: true, skipIds: rodSkips }) > 0
      // W57 (w56-l25-ne-run s4@56м: 11 убийств без смертей, но только 2 стержня — остальные оставались на полу за заслоном при hp 10..13!):
      // когда заслон уже перекрыл луч ВСЕХ ифритов (!seesMe), безопасно собираем стержни в 8 бл. при hp >= 10!
      const screenedRodReady = !pickupClear && !closeRodReady && !microRodReady && !fr() && hp >= 10 && !groundFoe &&
        !radar.incoming(now).length && !blazes.some(e => B.seesMe(bot, e) || feetDist(e) < 2.5) &&
        B.droppedRods(bot, 8, { reachable: true, skipIds: rodSkips }) > 0
      if ((pickupClear && B.droppedRods(bot, 12, { reachable: true, skipIds: rodSkips }) > 0) || closeRodReady || microRodReady || screenedRodReady) {
        try { await guard.raise(false) } catch {}
        phaseTo('сбор')
        const rods0 = countOf(bot, 'blaze_rod'), at0 = bot.entity.position.clone()
        const scoopDist = microRodReady ? 3.5 : closeRodReady ? closeRodRadius : 12
        const effectiveScoopDist = screenedRodReady ? 8 : scoopDist
        const scoopMs = microRodReady ? 1200 : (closeRodReady ? (hp >= 13 ? 3000 : 2500) : 5000)
        const minHpStop = closeRodReady ? 9 : 10
        await B.collectRods(bot, ctl, effectiveScoopDist, scoopMs, {
          skipIds: rodSkips,
          onFail: (id: any) => { rodSkipUntil.set(id, gameClock.now() + 12000) },
          stopIf: () => B.liveBlazes(bot, dead, fr() ? (stance ? 1.9 : 2) : reflexOn ? 2.2 : 3).length > 0 ||
            radar.incoming(gameClock.now()).length > 0 ||
            (!fr() && ((bot.health ?? 20) < minHpStop || B.liveBlazes(bot, dead, 24).some(e => radar.charged(e) && B.seesMe(bot, e) && radar.quietFor(e) < 700)))
        })
        out.collects++
        // Сбор вернулся сразу без стержня и без шага — попробовать убрать мешающий свой заслон и уступить тик.
        if (countOf(bot, 'blaze_rod') <= rods0 && bot.entity.position.distanceTo(at0) < 0.5) {
          out.idleCollects = (out.idleCollects || 0) + 1
          if (hp >= 12 && !radar.incoming(gameClock.now()).length) await clearOwnWall(spawner)
          await sleep(250)
        }
        continue
      }
      // 4б. ND_BLZ_CLIMB: ниже помоста — на помост (под FR или с зельем: шары не страшны, ближний отбивает шаг 1). Спавнер, увиденный
      // по пути, — дальше цель шаблона. Нет подъёма 20 с — 30 с прежним боем.
      if (climbOn && !spawner && now - spawnerLookAt > 2000) {
        spawnerLookAt = now
        spawner = B.visibleSpawner(bot, bot.registry, 20) || null
        if (spawner) out.spawnerSeen = xyz(spawner)
      }
      // Два ифрита и больше в 4 бл. и хп < 14 — не строить столб под ними (в прыжке ни шага назад, ни щита: bzH1-s17-3 21.10 — 20 → 0 за
      // 4 тика ближним трёх ифритов на столбе под троном); сперва бой с места. При полном хп — подъём (bzJ3-s19-1/-2: запрет при любом хп —
      // 7 срывов подъёма, бой снизу, 2–3 убийства за всю FR).
      // Подъём на помост доступен и без FR (уклонение/укрытие/щит, AGENTS.md: без жёсткого запрета «только с FR»).
      // W17B-3: без FR не лезть в открытый подъём под залпом заряженных ифритов (w17a-l2-blaze с4: 41 урона шарами на подъёме!).
      const climbPinned = !fr() && (blazes.filter(e => radar.charged(e) && B.seesMe(bot, e)).length >= 2 ||
        (!guard.stats?.worn && blazes.some(e => radar.charged(e) && B.seesMe(bot, e) && radar.quietFor(e) < 2000)))
      // W24 (w23-l2-blaze s2 шаг 3: 17.9 dmg mob_attack в «на помост»): без FR не лезть «на помост» спиной к ифриту в < 3.8 бл.
      // и при hp < 14 (сначала отлечиться в яме или отбросить ближнего ифрита!).
      const climbSafeNoFr = fr() || (hp >= 14 && !blazes.some(e => feetDist(e) < 3.8))
      const climbAllowed = climbOn && !climbPinned && climbSafeNoFr && (fr() || dodge || reflexOn || coverOn || (guard.stats?.worn && hp >= 12) || B.drinkable?.(bot) && (B.frSpendOk(bot, dead) || frClimb)) && !(climb && now < climb.offUntil) && (hp >= 14 || blazes.filter(e => feetDist(e) < 4).length < 2)
      // W19-2: гистерезис цели подъёма (держим выбранную клетку 6с, чтобы не метаться A↔B 1271 раз в секунду как s3 шаг 3!)
      const cc = climbAllowed
        ? (climb?.cell && now < (climb.lockUntil || 0) && bot.entity.position.y < climb.cell.y - 1.5
            ? climb.cell
            : climbCell(bot, spawner, blazes))
        : null
      if (cc) {
        if (!fr() && !climbDefer() && B.drinkable?.(bot)) {
          stopWalk()
          phaseTo('огнестойкость')
          await B.drinkFireResistance(bot)
          for (let i = 0; i < 40 && !fr(); i++) await sleep(100)
          out.drinks = (out.drinks || 0) + 1
          continue
        }
        const y = bot.entity.position.y, key = cc.toString()
        const dropPlinth = process.env.ND_BLZ_DROP_PLINTH === '1'
        const gap = dropPlinth || nav ? bot.entity.position.distanceTo(cc.offset(0.5, 0, 0.5)) : 0
        if (!climb) { climb = { best: y, bestAt: now, at: 0, key: '', gap, cell: cc, lockUntil: now + 6000 }; out.climb = { from: Math.floor(y), to: cc.y, tries: 0, fails: 0 } }
        if (!climb.cell || now >= (climb.lockUntil || 0)) { climb.cell = cc; climb.lockUntil = now + 6000 }
        if (y > climb.best + 0.9) { climb.best = y; climb.bestAt = now }
        if (gap < (climb.gap ?? Infinity) - 0.9) { climb.gap = gap; climb.bestAt = now }
        if (dropPlinth) { const m = bot.pathfinder.movements; if (m) m.maxDropDown = cc.y < y - 2.5 ? Math.max(3, Math.min(10, Math.floor(hp) - 6)) : 3 }
        // W19-2: надёжный подъём на помост с Δy >= 1.8..12 (w18-l2-blaze s3: упал на y=67 под трон y=77, 603с в «на помост»):
        // до 8 столбов по ≤6 бл.; если над головой перекрытие (под плитой трона) — пробить потолок (не спавнер!) или шагнуть
        // к ближней клетке с открытым верхом до вызова towerUp.
        // W19-2 + W22 (s4: 9 dmg в «столб к помосту»): не начинать столб без FR при hp < 14 или видимом заряженном ифрите,
        // и передавать abortIf в towerUp, чтобы рвать подъём при залпе, а не стоять на столбе 1×1 под фаерболами.
        const towerSafeNoFr = fr() || (hp >= 14 && !blazes.some(e => radar.charged(e) && B.seesMe(bot, e)))
        if (!nav && process.env.ND_BLZ_CLIMB_TOWER !== '0' && towerSafeNoFr && cc.y - y >= 1.8 && now - climb.bestAt > 4000 && bot.entity.onGround && (climb.towers || 0) < 8 &&
            !blazes.some(e => feetDist(e) < 2.6)) {
          const meF = bot.entity.position.floored()
          const roof2 = bot.blockAt(meF.offset(0, 2, 0))
          const roof3 = bot.blockAt(meF.offset(0, 3, 0))
          const blockedUp = (roof2 && roof2.boundingBox === 'block') || (roof3 && roof3.boundingBox === 'block')
          if (blockedUp) {
            // W202 (w201-l25 s3@10..19м: 536с под спавнером на y=59..66 при спавнере y=77, 0 убийств):
            // проверяем И roof2 И roof3 (не только roof2!), чтобы пробить навес крепости и не тратить попытки towerUp впустую!
            const SL: typeof import('./sealed') = require('./sealed')
            let dugRoof: any = 'skip'
            if (roof2 && roof2.boundingBox === 'block' && !/spawner|bedrock|chest|lava/.test(roof2.name)) {
              dugRoof = await SL.digCell(bot, meF.offset(0, 2, 0)).catch(() => 'err')
            } else if (roof3 && roof3.boundingBox === 'block' && !/spawner|bedrock|chest|lava/.test(roof3.name)) {
              dugRoof = await SL.digCell(bot, meF.offset(0, 3, 0)).catch(() => 'err')
            }
            if (dugRoof !== 'ok' && dugRoof !== 'air') {
              const { walkable }: typeof import('./walkable') = require('./walkable')
              const openCell = walkable(bot, bot.entity.position, { radius: 6, maxNodes: 300 })
                .find(n => n.d >= 1 &&
                  bot.blockAt(n.pos.offset(0, 2, 0))?.boundingBox === 'empty' &&
                  bot.blockAt(n.pos.offset(0, 3, 0))?.boundingBox === 'empty')
              if (openCell) {
                phaseTo('выход из-под навеса')
                await steer(openCell.pos.x, openCell.pos.y, openCell.pos.z, 0)
                climb.bestAt = now - 2000
                await sleep(150)
                continue
              }
            }
          }
          const n = Math.min(6, Math.ceil(cc.y - y))
          stopWalk()
          phaseTo('столб к помосту')
          const tw = await (require('./build') as typeof import('./build')).towerUp(bot, ctl, n, {
            sneak: true,
            abortIf: () => (!fr() && (radar.incoming(gameClock.now()).length > 0 ||
              B.liveBlazes(bot, dead, 16).some(e => radar.charged(e) && B.seesMe(bot, e) && radar.quietFor(e) < 1500))) ? 'залп ифрита' : null
          }).catch(e => ({ ok: false, placed: 0, reason: e.message }))
          if ((tw.placed || 0) > 0) climb.towers = (climb.towers || 0) + 1
          out.climb.towers = (out.climb.towers || 0) + 1
          out.climb.towered = (out.climb.towered || 0) + (tw.placed || 0)
          climb.bestAt = gameClock.now()
          await sword()
          continue
        }
        // W202 (w201-l25 s3@10..19м: на y=59..66 при спавнере y=77 откат 45с × 9 съел 9 минут с 0 убийств!):
        // при глубоком перепаде (cc.y - y >= 4) даём 20с на копку/ступеньки кирпича крепости, а если на текущем
        // уровне НЕТ достижимых видимых ифритов — держим паузу <=6с вместо 45с, чтобы сразу продолжать подъём на помост!
        const climbStallMs = cc.y - y >= 4 ? 20000 : 10000
        if (now - climb.bestAt > climbStallMs) {
          out.climb.fails++
          const anyBlazeOnLevel = blazes.some(e => Math.abs(eyeDy(e)) <= 4.5 && B.seesMe(bot, e))
          const backoff = anyBlazeOnLevel ? Math.min(45000, 15000 * Math.min(3, out.climb.fails)) : 6000
          climb.offUntil = now + backoff; climb.bestAt = now + backoff; climb.cell = null; stopWalk()
        } else {
          if (climb.key !== key) { climb.key = key; climb.gap = gap; out.climb.tries++ }
          phaseTo('на помост')
          await steer(cc.x, cc.y, cc.z, nav ? 0 : 1)
          await sleep(100)
          continue
        }
      }
      if (climb && out.climb && !cc) out.climb.at = Math.floor(bot.entity.position.y)
      // DROP_PLINTH: большой спуск — только на ходу к помосту; вне подъёма — прежние 3 (иначе «к ифриту» с помоста прыгал на 7–10 вниз:
      // vN1-s19-1 — «подъём 74→67», под помостом весь FR).
      if (!cc && process.env.ND_BLZ_DROP_PLINTH === '1' && stance && bot.pathfinder.movements && bot.pathfinder.movements.maxDropDown !== 3) bot.pathfinder.movements.maxDropDown = 3
      // 5. Подойти к видимому ифриту на высоте глаз (−2…+2): под огнестойкостью — всегда, без неё — с 12+ хп.
      // Ифрит висит над целью на triangle(0.5, 6.891) от её глаз (Blaze.customServerAiStep, смена раз в 100 тиков) — чаще всего на
      // уровне глаз: под огнестойкостью встать под ним и ждать спуска/прыгать; без неё — только к тем, кто на высоте глаз ±2.
      // STANCE под FR: и к ифритам высоко над нами (до 12, в 16 бл.) — пол под ними и есть помост трона, путь — столбом/ступенями.
      // ND_BLZ_PLINTH_STAY=1 (blz 21.10): на помосте — к ифриту только над помостом (≤ 3.5 от спавнера по горизонтали, глаза ≤ +3: удар
      // с прыжка): ход «к ифриту» за висящими вне помоста съедал 60–80 с из 180 FR (pA03/pA14-s17-1, phaseS) и сбрасывал с помоста (nS06:
      // 75 → 61). Остальные сами спустятся к глазам цели (Blaze.allowedHeightOffset) или их сменят новые из спавнера.
      const stay = process.env.ND_BLZ_PLINTH_STAY === '1' && !!spawner && onPlinth(bot, spawner)
      // ND_BLZ_CHASE_CAP=1 (blz 21.10): за ифритом, к которому 6 с не стало ближе на 1 бл., — не гнаться 20 с (выбрать другого или ждать у
      // спавнера): «к ифриту» съедал 132 с из 180 FR (vN1-s19-1 — первое убийство на 146-й с), 63–82 с (pA03/pA14).
      // COVER: и предел погони (cv5-s16: «к ифриту» 266 с из 396 за недостижимыми).
      const chaseCap = process.env.ND_BLZ_CHASE_CAP === '1' || coverOn
      // W17B-3: ускоренный темп вылазок без FR: выход при hp >= 12 (было 14), рост допуска loneOk каждые 6с (было 15с) и дальность 18 бл.
      const sortie = coverOn && !fr() && hp >= 12
      const dropOk = (e: any) => !coverOn || fr() || (require('./blaze/radar') as typeof import('./blaze/radar')).floorBelow(bot, e, bot.entity.position)
      const loneOk = (e: any) => {
        if (!coverOn || fr()) return true
        const C: typeof import('./blaze/cover') = require('./blaze/cover')
        const me = bot.entity.position, tp = e.position, dx = me.x - tp.x, dz = me.z - tp.z, L = Math.hypot(dx, dz) || 1
        const R = underHit && eyeDy(e) >= 2.4 ? 0.9 : 2.1
        const f = B.floorUnder(bot, tp.offset(dx / L * R, 0, dz / L * R))
        const allow = Math.min(3, 1 + Math.floor((now - (out.engagedAt ?? t0)) / 6000))
        return !!f && C.exposure(bot, f, blazes.filter(x => x !== e)).n <= allow
      }
      // WALL: к ифриту, чей залп вот-вот (заряжен, первый шар < 2 с), не идти — в упор шар не обойти; бить после залпа (откат 5 с + заряд 3).
      // W21 + W22 + W58 (w57-l25-ne-run s3@10..13м: стоял на y=75 в 2 бл. ниже спавнера y=77, и дефолтный лимит eyeDy<=2
      // отсекал всех ифритов на помосте → 183с с убил:0!): при известном спавнере допускаем eyeDy<=4.0 и дальность 16 бл.!
      const maxEyeDyNoFr = underHit && !fr() ? 4.2 : (sortie || !!spawner) ? 4.0 : stay || chaseCap && spawner ? 3 : fr() ? (stance ? 12 : 5) : 3.2
      const maxApproachDist = (stance && fr() || sortie) ? 18 : spawner ? 16 : 14
      const target = blazes.filter(e => !(chaseCap && (chase.skip.get(e.id) ?? 0) > now) && (B.seesMe(bot, e) || sortie && feetDist(e) <= 18) && loneOk(e) && dropOk(e) &&
        !(wallOn && !fr() && radar.charged(e) && radar.quietFor(e) < 2000) && eyeDy(e) >= -2 && eyeDy(e) <= maxEyeDyNoFr && e.position.distanceTo(bot.entity.position) <= maxApproachDist &&
        (!stay || flat(e.position, spawner.offset(0.5, 0, 0.5)) <= 3.5))
        .sort((a, b) => ((B.seesMe(bot, b) ? 1 : 0) - (B.seesMe(bot, a) ? 1 : 0)) || (a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position)))[0]
      // COVER: два и больше заряженных ифрита с лучом к телу — не подходить (залпы с разных сторон, рефлекс мечется: cv11 урон под
      // рефлексом 20–45 за сцену), а в укрытие (ветка 7); бить того, кто уже в досягаемости, — ветка 1 выше.
      const pinned = coverOn && !fr() && blazes.filter(e => radar.charged(e) && B.seesMe(bot, e)).length >= 2
      if (pinned) out.pinned = (out.pinned || 0) + 1
      // W23: без FR и с едой на отхил начинать новую атаку только при hp >= 14 (при hp < 14 — сначала яма/лечение до 18 хп!).
      const attackHpMin = !fr() && canRegenInPit ? 14 : 12
      if (target && !pinned && (fr() || hp >= attackHpMin)) {
        // Без огнестойкости — подход со щитом к цели: шар спереди гасится целиком и не поджигает (BlocksAttacks, фронт 90°); шаг медленнее,
        // зато очередь на подходе не жжёт (bn5: смерть за 25–570 с от шаров и горения).
        if (!fr()) {
          try { await bot.lookAt(B.blazeEye(target), true); await guard.raise(true) } catch {}
        } else { try { await guard.raise(false) } catch {} }
        if (chaseCap) {
          const d = feetDist(target)
          if (chase.id !== target.id) { chase.id = target.id; chase.at = now; chase.best = d }
          else if (d < chase.best - 1) { chase.best = d; chase.at = now }
          else if (now - chase.at > 1500 && hp >= 12 && !radar.incoming(now).length &&
            !blazes.some(e => radar.charged(e) && B.seesMe(bot, e) && radar.quietFor(e) < 2500) &&
            await clearOwnWall(target.position)) {
            chase.at = gameClock.now(); continue
          }
          else if (now - chase.at > 3500) {
            stopWalk()
            // W111: 322 подхода за 159 с, без единого взмаха по семи видимым ифритам, с луком и стрелами.
            if (allowRanged && B.seesMe(bot, target) && !others.some(e => B.reachTo(bot, e) <= 4) &&
                (fr() || !radar.incoming(now).length && !blazes.some(e => radar.charged(e) && B.seesMe(bot, e))) &&
                bot.inventory.items().some(i => i.name === 'bow') && bot.inventory.items().some(i => /^(?:spectral_|tipped_)?arrow$/.test(i.name))) {
              phaseTo('лук по недосягаемому ифриту')
              const { campShoot } = require('./blaze/camp/moves') as typeof import('./blaze/camp/moves')
              const shot = await campShoot({ bot, ctl, dead, equipSword: sword }, target)
              if (shot.shot) { out.arrows++; chase.at = gameClock.now(); continue }
            }
            chase.skip.set(target.id, now + 25000); chase.id = null; out.chaseSkips = (out.chaseSkips || 0) + 1; continue
          }
        }
        out.engagedAt = now
        if (now - goalAt > 400) {
          goalAt = now
          phaseTo('к ифриту')
          out.approaches++
          // STANCE + W21 (w20-l2-blaze s1: 447с в «к ифриту» с 2 взмахами!): раньше R=2.8 + steer(..., 1) останавливали тело в
          // 2.8 + 1.0 = 3.8 бл. при REACH=2.95 — бот стоял вне удара до chaseSkip! Теперь R=2.1 + steer(..., 0), а в ≤4.2 бл. при
          // reach > REACH и совпадении клетки f === me — прямой шаг steer(tp, 2) в дистанцию удара ≤2.95.
          const me = bot.entity.position, tp = target.position, dx = me.x - tp.x, dz = me.z - tp.z, L = Math.hypot(dx, dz) || 1
          const R = underHit && eyeDy(target) >= 2.4 ? 0.9 : reflexOn ? 2.1 : 2.0
          const aimAt = stance ? tp.offset(dx / L * R, 0, dz / L * R) : tp
          const f = B.floorUnder(bot, aimAt) || aimAt.floored()
          if (feetDist(target) <= 4.2 && B.reachTo(bot, target) > REACH && me.floored().equals(f)) {
            await steer(tp.x, tp.y, tp.z, 2)
          } else {
            await steer(f.x, f.y, f.z, 0)
          }
        }
        await sleep(100)
        continue
      }
      // 6. Без огнестойкости — щит к заряженному с лучом ТОЛЬКО если щит реально надет (без щита стоять на месте и ловить 3 шара нельзя!).
      const charged = !fr() && !!guard.stats?.worn && blazes.find(e => B.seesMe(bot, e) && radar.charged(e))
      if (charged) {
        stopWalk()
        phaseTo('щит')
        try { await bot.lookAt(B.blazeEye(charged), true); await guard.raise(true) } catch {}
        await sleep(50)
        continue
      }
      // Расчистка объёма спавна по цене blaze-clear.plan в затишье (вкл. по умолчанию, ND_BLZ_MELEE_CLEAR=0 — выкл.).
      if (process.env.ND_BLZ_MELEE_CLEAR !== '0' && spawner && now >= (out.clearNext || 0) && !blazes.some(e => feetDist(e) < 6) && !radar.incoming(now).length &&
          !blazes.some(e => B.seesMe(bot, e) && radar.charged(e)) && bot.entity.onGround) {
        out.clearNext = now + 4000
        const clearing: typeof import('./blaze-clear') = require('./blaze-clear')
        if (!out.clearObserved) { try { clearing.observe(bot, spawner) } catch {}; out.clearObserved = true }
        const remaining = Math.max(0, want - countOf(bot, 'blaze_rod') - B.droppedRods(bot, 16, { reachable: true }) - blazes.length * 0.5)
        const plan = remaining > 0 ? (() => { try { return clearing.plan(bot, spawner, { rods: remaining, protectedCells: [], horizon: (deadline - now) / 1000, windowMs: 4000 }) } catch { return null } })() : null
        if (plan) {
          stopWalk()
          phaseTo('расчистка спавнера')
          const safe = () => countOf(bot, 'blaze_rod') < want && !B.liveBlazes(bot, dead, 6).length && !radar.incoming(gameClock.now()).length && !!bot.entity.onGround
          const r = await clearing.execute(session, ctl, plan, safe).catch(e => ({ ok: false, why: e.message }))
          ;(out.clearing ||= []).push({ ok: !!r.ok, pos: xyz(plan.pos), gain: plan.gain, why: r.why })
          await sword()
          continue
        }
      }
      // 7. Никого в досягаемости — стоять у спавнера (спавн в ±4 от него, работает при игроке в 16).
      try { await guard.raise(false) } catch {}
      // ND_BLZ_COVER=1: без FR ждать не на виду — в ближней клетке, куда не смотрит ни один ифрит (blaze/cover.ts), в 13 бл. от спавнера;
      // в укрытии — стоять (не к помосту). Пересчёт раз в секунду.
      if (coverOn && !fr() && now >= (out.coverOffUntil || 0)) {
        const C: typeof import('./blaze/cover') = require('./blaze/cover')
        // И скелеты-лучники (cv8-s15: смерть от стрел скелета, 21 урона).
        const all = [...B.liveBlazes(bot, dead, 32), ...others.filter(e => /^(skeleton|stray)$/.test(e.name))]
        if (!all.length) out.coverCell = null
        else if (now - (out.coverAt || 0) > 1000) {
          out.coverAt = now
          // W18-4: при низком хп (<12) безопасность важнее дистанции от спавнера (minSpawner: 0), иначе на тонком мосту
          // единственная клетка укрытия отбрасывалась и тело стояло в открытом «жду ифритов» (w17c-l2-blaze s4).
          const c = C.coverCell(bot, all, { spawner, minSpawner: hp < 12 ? 0 : 3.5, charged: e => radar.charged(e) })
          out.coverCell = c ? c.pos : null
          if (c) out.covers = (out.covers || 0) + 1
        }
        if (out.coverCell && !bot.entity.position.floored().equals(out.coverCell)) {
          goalAt = now
          phaseTo('в укрытие')
          await steer(out.coverCell.x, out.coverCell.y, out.coverCell.z, 0)
          await sleep(100)
          continue
        }
        // W18-4: на открытом мосту укрытие не нашлось, но hp < 12 и ифрит нас видит — поставить заслон screenCells на месте.
        if (!out.coverCell && hp < 12 && bot.entity.onGround && now >= wall.nextAt && blazes.some(e => B.seesMe(bot, e))) {
          stopWalk()
          const W: typeof import('./blaze/wall') = require('./blaze/wall')
          const scr = await W.placeBlazeScreen(bot, ctl, blazes, { maxTargets: 1, timeoutMs: 450, charged: x => radar.charged(x), onPlaced: recordOwnWall })
          wall.nextAt = gameClock.now() + 800
          if (scr.placed > 0) {
            out.pitFailScreens = (out.pitFailScreens || 0) + scr.placed
            phaseTo('заслон на мосту')
            await sleep(80)
            continue
          }
        }
        const farSp = hp < 12 || !spawner || Math.hypot(bot.entity.position.x - spawner.x - 0.5, bot.entity.position.z - spawner.z - 0.5) >= 3.5
        // W17B-3 + W19-2: НЕ замирать навечно в «в укрытии» (w18-l2-blaze s1 шаг 2: 378.8с в «в укрытии» с 0 убийств,
        // т.к. hp < 12 без еды при exposure.w === 0 навсегда держало activeFireThreat=true!).
        // Держать укрытие только при реальной угрозе (pinned / залп с лучом / видимый ифрит при hp < 12) ИЛИ активном лечении;
        // если за 15с в укрытии ХП не выросло на +1 и залпа нет — снять укрытие на 20с и выходить в бой!
        const hasFood = hasFoodInv()
        const healingInCover = hp < 16 && ((bot.food ?? 20) >= 18 || hasFood)
        const seesShooting = blazes.some(e => radar.charged(e) && B.seesMe(bot, e))
        const activeFireThreat = all.length > 0 && (pinned || seesShooting || (hp < 12 && blazes.some(e => B.seesMe(bot, e))))
        if (farSp && (healingInCover || activeFireThreat) && C.exposure(bot, bot.entity.position.floored(), all).w === 0) {
          if (phase !== 'в укрытии') { out.coverSince = now; out.coverHp0 = hp }
          else if (hp >= (out.coverHp0 ?? hp) + 1) { out.coverSince = now; out.coverHp0 = hp }
          // W20-2 (s1@161с): НЕ выгонять бота из укрытия по 15с таймауту на низком хп (< 14), когда рядом (< 10 бл.) есть ифриты!
          // Выходить по таймауту только при hp >= 14 ИЛИ если ближних ифритов нет (< 10 бл.) и лечиться уже нечем.
          const nearBlaze = blazes.some(e => feetDist(e) < 10)
          const safeToLeaveCover = hp >= 14 || (!nearBlaze && !healingInCover)
          const coverStalled = !pinned && !seesShooting && safeToLeaveCover && now - (out.coverSince || now) >= 15000 && hp <= (out.coverHp0 ?? hp)
          if (coverStalled) {
            out.coverOffUntil = now + 20000
            out.coverCell = null
            out.coverBreaks = (out.coverBreaks || 0) + 1
          } else {
            stopWalk()
            phaseTo('в укрытии')
            // В укрытии — лечение едой: при хп < 16 и сытости < 20 (быстрая регенерация — только при 20 и насыщении, FoodData 1.21.11).
            const coverEatCd = (out.bridgePitFails || 0) >= 2 ? 1500 : 3000
            if ((bot.health ?? 20) < 16 && (bot.food ?? 20) < 20 && hasFood && now - (out.coverEatAt || 0) > coverEatCd &&
                !blazes.some(e => B.seesMe(bot, e)) && !radar.incoming(now).length) {
              out.coverEatAt = now
              try { await actions.eat(session, {}); out.eats++; out.coverEats = (out.coverEats || 0) + 1 } catch {}
              await sword()
              continue
            }
            await sleep(150)
            continue
          }
        }
      }
      // 7а. W17B-3: поиск ифритов по звуку включён по умолчанию (ND_BLAZE_SEEK_HEARD !== '0') и с 5с без луча
      // (w17a-l2-blaze с3 шаги 2–3: 800с с 0 убийств, т.к. ифриты за стенами заполнили лимит спавнера 6).
      if (process.env.ND_BLAZE_SEEK_HEARD !== '0') {
        if (blazes.some(e => B.seesMe(bot, e))) seenAt = now
        if (now - seenAt > 5000 && now - seekAt > 3500) {
          const S: typeof import('./perception/senses') = require('./perception/senses')
          const h = S.heard(bot, { sinceMs: 8000, match: /blaze/ })[0]
          const q = h && S.hearPoint(bot, h)
          if (q) {
            seekAt = now
            goalAt = now
            out.seeks = (out.seeks || 0) + 1
            phaseTo('на звук ифрита')
            await steer(q.x, q.y ?? bot.entity.position.y, q.z, 3)
            await sleep(150)
            continue
          }
        }
      }
      // W28 (w27-l2-blaze s4: 792с в 6 бл. от спавнера с melee=0, balls=0 за стеной/перегородкой!):
      // если >12с нет видимых ифритов и мы не на помосте (>3.5 бл. от спавнера), честно пробить 1 видимый блок (windowForPost
      // или свой заслон) в сторону спавнера — без рентгена, только pick.blockSeen и digMs <= 1500.
      if (spawner && !onPlinth(bot, spawner) && bot.entity.position.distanceTo(spawner.offset(0.5, 0.5, 0.5)) > 3.5 &&
          now - seenAt > 12000 && now >= (out.spawnerBreachAt || 0) && hp >= 12 &&
          !radar.incoming(now).length && bot.entity.onGround && !blazes.some(e => feetDist(e) < 4)) {
        if (await clearOwnWall(spawner)) {
          out.spawnerBreachAt = gameClock.now() + 1500
          await sleep(80)
          continue
        }
        const win = B.windowForPost ? B.windowForPost(bot, spawner) : null
        if (win && win.ms <= 1500 && win.pos.y >= Math.floor(bot.entity.position.y)) {
          stopWalk()
          phaseTo('проход к спавнеру')
          const SL: typeof import('./sealed') = require('./sealed')
          const rWin = await SL.digCell(bot, win.pos, {
            interrupted: () => ctl.aborted || radar.incoming(gameClock.now()).length > 0 || B.liveBlazes(bot, dead, 6).some(e => feetDist(e) < 3.5)
          }).catch(() => 'err')
          out.spawnerBreachAt = gameClock.now() + 2500
          if (rWin === 'ok' || rWin === 'air') {
            out.spawnerBreaches = (out.spawnerBreaches || 0) + 1
            await sword()
            continue
          }
        } else {
          out.spawnerBreachAt = now + 4000
        }
      }
      // ND_BLZ_CLIMB: ждать на полу помоста у спавнера (новые ифриты родятся в досягаемости), а не в 3.5–5 от него — это уже ступени
      // и стены трона (co11-s19-1: 10 убийств за 6 мин FR, тело на стене y73, 453 «к ифриту»).
      const plinth = climbOn && spawner && !onPlinth(bot, spawner) && now - goalAt > 800 ? plinthCells(bot, spawner).sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position))[0] : null
      if (plinth) {
        goalAt = now
        phaseTo('на помост к спавнеру')
        await steer(plinth.x, plinth.y, plinth.z, 0.5)
      } else if (spawner && !(climbOn && onPlinth(bot, spawner)) && bot.entity.position.distanceTo(spawner.offset(0.5, 0.5, 0.5)) > (stance ? 5 : 3.5) && now - goalAt > 800) {
        goalAt = now
        phaseTo('к спавнеру')
        await steer(spawner.x, spawner.y, spawner.z, stance ? 3.5 : 2)
      } else if (stance && blazes.some(b => feetDist(b) < (!fr() && hp < 12 ? 3.5 : 2.1)) && bot.entity.onGround &&
          await backstep(blazes.filter(b => feetDist(b) < (!fr() && hp < 12 ? 3.5 : 2.1)).sort((a, b) => feetDist(a) - feetDist(b))[0])) {
        phaseTo('шаг назад от ифрита')
      } else {
        // W21 + W27 + W28: не сносить активные защитные заслоны в первые 60с активного боя (w27-l2-blaze s1..s3);
        // пока ифриты видны (<5с назад) разбирать только при >=16 блоках, а если обзор перекрыт (>=5с без видимых ифритов) — сразу!
        const quietNoSight = now - seenAt >= 5000
        const wallClearThreshold = quietNoSight ? 1 : 16
        const idleWait = phase === 'жду ифритов' && now - phaseAt > (quietNoSight || ownWalls.size >= 16 ? 1500 : 3000)
        if (idleWait && !pinned && hp >= (quietNoSight ? 12 : 14) && ownWalls.size >= wallClearThreshold &&
            !blazes.some(e => radar.charged(e) && B.seesMe(bot, e) && radar.quietFor(e) < 2500) &&
            !radar.incoming(now).length && await clearOwnWall(blazes[0]?.position || spawner)) {
          await sleep(80); continue
        }
        const nearB = idleWait && !pinned && (fr() || hp >= 12) && now - goalAt > 1200
          ? blazes
              .filter(e => !(chaseCap && (chase.skip.get(e.id) ?? 0) > now) && e.position.distanceTo(bot.entity.position) <= 20 && eyeDy(e) <= 6 &&
                !(wallOn && !fr() && radar.charged(e) && radar.quietFor(e) < 2000))
              .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))[0]
          : null
        if (nearB) {
          goalAt = now
          out.idleNudges = (out.idleNudges || 0) + 1
          phaseTo('выход к ифриту')
          await steer(nearB.position.x, nearB.position.y, nearB.position.z, 2)
        } else if (idleWait && !pinned && spawner && hp >= 12 && now - seenAt >= 18000 && now - (out.idleOrbitAt || 0) >= 18000) {
          // W31 (w30-l2-blaze s4 Try 3: 233с в «жду ифритов» на -244,70,-92 в 4 бл. от спавнера с 0 ифритов):
          // периодически смещаться на другую клетку помоста и осматриваться вокруг спавнера.
          out.idleOrbitAt = now
          const pCells = plinthCells(bot, spawner).filter(c => c.distanceTo(bot.entity.position) >= 2)
          const targetCell = pCells.length
            ? pCells[(out.idleOrbitIdx = ((out.idleOrbitIdx || 0) + 1) % pCells.length)]
            : spawner
          goalAt = now
          out.idleOrbits = (out.idleOrbits || 0) + 1
          phaseTo('обход спавнера')
          await steer(targetCell.x, targetCell.y, targetCell.z, pCells.length ? 0.5 : 2)
        } else phaseTo('жду ифритов')
      }
      await sleep(150)
    }
  } finally {
    phaseTo('конец')
    stopWalk()
    try { out.shield = guard.report(); out.shieldMs = Math.round((out.shield.upSeconds || 0) * 1000) } catch {}
    // Перед началом выхода держим действующий щит. Владение и подписки
    // переезжают в rodsLeave либо закрываются вместе с прерванным боем.
    if (out.bail && !ctl.aborted && holdForExit) holdForExit(guard)
    else guard.close?.()
    shieldTrace?.close()
    if (reflex) {
      reflex.stop()
      const rs = radar.stats, r1 = (x: number) => Math.round(x * 100) / 100
      out.reflex = { ...reflex.stats, radar: { balls: rs.balls, offMax: rs.offMax, offAvg: rs.offN ? r1(rs.offSum / rs.offN) : null, lagAvg: rs.lagN ? r1(rs.lagSum / rs.lagN) : null } }
    }
    try { radar.stop() } catch {}
    bot.removeListener('entityHurt', onHurt)
    bot.removeListener('heldItemChanged', onHeld)
    bot.removeListener('health', onHealth)
    try { bot.pathfinder.setMovements(saved) } catch {}
  }
  out.at = xyz(bot.entity.position)
  out.kills = dead.size - dead0
  if (!out.stopped && ctl.aborted) out.stopped = 'прервано'
  return out
}

export { meleeCamp, climbCell }

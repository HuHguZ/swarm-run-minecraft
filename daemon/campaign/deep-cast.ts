'use strict'
// Литьё в глубине: лава по слуху, у штрека, вода через шахту, подход к лаве для литья.
import { OW_HEAR, DEEP_Y } from './flags'
import { strategyInterrupted, state, sit, died, known, descendLava, deepLava, heardLava, surfaceShaft, shaftWaterSeen,
  knownWater, skyLavaSeen, setDeepLava, setHeardLava, setKnownWater, setLavaSourceKnown, setSurfaceShaft, setWaterDeepFailAt } from './state'
import { log } from './log'
import { have, y, dim, LOGS, COBBLE, FOOD, lighter } from './queries'
import { refresh, readMemory, stopLava, lavaBad } from './observe'
import { near3 } from './stages/table'
import { act } from './act'
import { mobInTheWay, cavesFoes } from './danger'
import { recoverGuard } from './guards'
import { craft, sticks, spares, unclutter, ensurePreNetherKit, smeltAll } from './kit'
import { descend, toSurface } from './underground'
import { castForKit } from './portal-kit'
import { toShaftColumn } from './scout'
import * as gameClock from '../src/game-clock'
const deepBad = [] // лава, у которой окно или место не вышли
let lastLavaListen: { x: number; y: number; z: number; t: number } | null = null
async function listenForLava (where) {
  if (heardLava && gameClock.now() - heardLava.t < 20 * 60000 && near3(heardLava.from, 32)) return
  // W4-4a: не спамить portal cast listen:16 в пределах 12 бл. по горизонтали / 8 бл. по вертикали (даже при пустом слухе).
  if (lastLavaListen && state.pos &&
      Math.hypot(state.pos.x - lastLavaListen.x, state.pos.z - lastLavaListen.z) < 12 &&
      Math.abs(state.pos.y - lastLavaListen.y) < 8 &&
      gameClock.now() - lastLavaListen.t < 90000) return
  const h = await act('portal', { mode: 'cast', listen: 16, timeoutSeconds: 30 })
  if (state.pos) lastLavaListen = { x: state.pos.x, y: state.pos.y, z: state.pos.z, t: gameClock.now() }
  const heard = h.detail && Array.isArray(h.detail.heard) && h.detail.heard[0]
  if (!heard || !state.pos) return
  setHeardLava({ ...heard, from: { x: Math.floor(state.pos.x), y: Math.floor(state.pos.y), z: Math.floor(state.pos.z) }, t: gameClock.now() })
  log(`слышу лаву (${where}): ${heard.dir}, ~${heard.dist} бл., высота ${heard.height ?? '?'} — запомнил для литья`)
}
async function toHeardLava () {
  const H = heardLava
  setHeardLava(null)
  if (!H || !state.pos || gameClock.now() - H.t > 30 * 60000 || !near3(H.from, 96)) return null
  log(`литьё: к лаве, услышанной у ${H.from.x},${H.from.y},${H.from.z} (${H.dir}, ~${H.dist} бл.)`)
  if (!near3(H.from, 3)) await act('goto', { x: H.from.x, y: H.from.y, z: H.from.z, range: 2, timeoutSeconds: 90 })
  if (died || !near3(H.from, 6)) return null
  const v = { east: [1, 0], west: [-1, 0], south: [0, 1], north: [0, -1] }[H.dir] || [0, 0]
  const flat = H.flat || 0
  const dy = Number.isFinite(H.height) ? H.height : 0
  const T = { x: Math.round(state.pos.x + v[0] * flat), y: Math.round(state.pos.y + 1.62 + dy), z: Math.round(state.pos.z + v[1] * flat) }
  if (Math.abs(dy) <= 2) {
    const t = await act('tunnel', { direction: H.dir, length: Math.max(3, Math.min(20, flat + 2)), torchEvery: 0, timeoutSeconds: 120 })
    const lv = /лава на (-?\d+),(-?\d+),(-?\d+)/.exec(String((t.detail && t.detail.stopped) || ''))
    if (lv) return { x: +lv[1], y: +lv[2], z: +lv[3] }
  } else {
    await act('goto', { x: T.x, y: T.y + 1, z: T.z, range: 3, timeoutSeconds: 60 })
  }
  if (died) return null
  const o = await act('observe', { radius: 32 })
  const sv = (Array.isArray(o.detail && o.detail.blocks) ? o.detail.blocks : []).find(b => b && b.name === 'lava' && b.nearest)
  if (sv && !cavesFoes(o)) return sv.nearest
  return null
}
// W123/s10: отказ штрека сам по себе не даёт знания о мобе за стеной.
// Нужны видимый Warden или свежий субтитр. Радиус опасности тот же, что в flee.
async function leaveWardenAtLava (back?: { x: number; y: number; z: number }) {
  if (died || strategyInterrupted) return true
  if (!state.pos || dim() !== 'overworld') return false
  const view = await act('perceive', { mode: 'entities', radius: 32, rememberMs: 0 })
  if (died || strategyInterrupted || view.status === 'interrupted') return true
  const wardens = (view.detail?.entities || []).filter(e => e?.name === 'warden')
  const seen = wardens.find(e => e.seen && e.pos && e.dist <= 20)
  const nearby = s => s?.who === 'warden' && s.ago <= 4 && ['рядом', 'близко', 'средне'].includes(s.band)
  let heard = wardens.find(e => nearby(e.heard))?.heard
  // Звук с позицией может не иметь привязки к id сущности.
  if (!seen && !heard) {
    const sounds = await act('perceive', { mode: 'heard', sinceSeconds: 4 })
    if (died || strategyInterrupted || sounds.status === 'interrupted') return true
    heard = (sounds.detail?.heard || []).find(nearby)
  }
  if (!seen && !heard) return false
  const me = { ...state.pos }
  const vectors = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] }
  const [dx, dz] = seen ? [seen.pos.x - me.x, seen.pos.z - me.z] : vectors[heard.dir4] || [0, 0]
  const dist = Math.hypot(dx, dz)
  // В уже пройденный штрек можно отойти без новой копки, если он ведёт от угрозы.
  const reverse = back && Math.hypot(back.x - me.x, back.z - me.z) >= 16 &&
    (back.x - me.x) * dx + (back.z - me.z) * dz <= 0
  log(`литьё глубоко: ${seen ? 'вижу' : 'слышу'} Warden — отхожу ${reverse ? 'по своему штреку' : 'от угрозы'}`)
  // Уходим от этого подхода. Лава остаётся доступной после смены обстановки.
  if (known.lava && near3(known.lava, 24)) { known.lava = null; setLavaSourceKnown(false) }
  setDeepLava(null)
  setHeardLava(null)
  if (reverse || dist > 0) {
    const goal = reverse ? back : { x: Math.round(me.x - 20 * dx / dist), z: Math.round(me.z - 20 * dz / dist) }
    const move = await act('goto', { ...goal, range: 2, walkOnly: true, descent: false, pearl: false, timeoutSeconds: 12 })
    if (died || strategyInterrupted || move.status === 'interrupted' || !near3(me, 4)) return true
  }
  if (seen) await act('flee', { safeDist: 20, timeoutSeconds: 12 })
  return true
}

async function deepCast () {
  // W23: unified blacklist check (deepBad + lavaBadSites) + tactical-interrupt helper so deepCast neither
  // resurrects dried ruin puddles (w22-l2-ow slot-4) nor spins 6 min ignoring TACTICAL at y=-54 (slot-1).
  const isBadDeepLava = (pt: any) => !pt ||
    deepBad.some(b => Math.hypot(b.x - pt.x, b.y - pt.y, b.z - pt.z) < 8) ||
    (typeof lavaBad === 'function' && lavaBad(pt))
  const tacticalStop = (r: any) => !!(r && (r.status === 'interrupted' || r.code === 'TACTICAL'))
  if (deepLava && (!near3(deepLava, 48) || isBadDeepLava(deepLava))) setDeepLava(null)
  // W17C (w17b-l2-ow slot-3): before spares(300) and ND_OW_DEEP_SHAFT (`tunnel down length=64` to -54),
  // guarantee stone/iron pickaxes so spares() doesn't burn planks on 4 wooden pickaxes and shaft doesn't abort on stone!
  const pickIronRe = /^(iron|diamond|netherite)_pickaxe$/
  const pickStoneRe = /^(stone|iron|diamond|netherite)_pickaxe$/
  if (!died && !strategyInterrupted && typeof craft === 'function' && !have(pickIronRe) && have(pickStoneRe) < 2) {
    if (have(COBBLE) < 6) {
      const stBefore = have('stone'), cbBefore = have(COBBLE)
      await act('mine', { block: 'stone', count: 6 - have(COBBLE), radius: 24, dry: true, timeoutSeconds: 45 })
      if (typeof refresh === 'function') await refresh()
      // W31 (w30-l3-fullrun slot-1): drop Silk Touch golden_pickaxe if mining stone yielded stone instead of cobblestone.
      if (!died && !strategyInterrupted && have('stone') > stBefore && have(COBBLE) === cbBefore && have('golden_pickaxe') > 0) {
        log('литьё глубоко: золотая кирка с Шёлковым касанием даёт stone вместо булыжника — выбрасываю её')
        await act('drop', { item: 'golden_pickaxe', count: 1 })
        if (typeof refresh === 'function') await refresh()
      }
      if (!died && !strategyInterrupted && have(COBBLE) < 6 && y() > 20) {
        await act('dig_down', { mode: 'stairs', depth: 4, torchEvery: 0, timeoutSeconds: 45 })
        if (typeof refresh === 'function') await refresh()
      }
    }
    if (!died && !strategyInterrupted && have(COBBLE) >= 3) {
      if (have('stick') < 4 && typeof sticks === 'function') { await sticks(4); if (typeof refresh === 'function') await refresh() }
      for (let p = 0; p < 2 && have(pickStoneRe) < 2 && have(COBBLE) >= 3 && have('stick') >= 2 && !died && !strategyInterrupted; p++) {
        if (!(await craft('stone_pickaxe'))) break
        if (typeof refresh === 'function') await refresh()
      }
    }
  }
  // W167 + W172 (w171-l3 s2/s3/s4 all entered Nether from y=-54 with 0 logs/planks despite 150-418 stone ->
  // early ReturnHomeForSupply back into y=-54 with 0 pickaxes -> 30-114m bare-hand deepslate climb):
  // before descending from daytime surface to y=-54, guarantee >= 32 planks-equiv (8 logs) so the bot still carries
  // >= 16-24 planks into the Nether after digging to -54 (enough for 8-12 extra stone pickaxes in the Nether!).
  const logReDive = typeof LOGS !== 'undefined' ? LOGS : /_(?:log|stem)$/
  const woodPlanksBeforeDive = have(logReDive) * 4 + have(/_planks$/)
  if (!died && !strategyInterrupted && dim() === 'overworld' && sit.surface && !sit.night && !sit.inWater && !sit.foes &&
      y() >= 40 && woodPlanksBeforeDive < 32) {
    const needLogs = Math.max(4, Math.min(8, Math.ceil((32 - woodPlanksBeforeDive) / 4)))
    log(`литьё глубоко: спускаюсь к −54 с малым запасом дерева (${woodPlanksBeforeDive}/32 досок) — сначала беру ${needLogs} брёвен поверху на кирки и Ад`)
    await act('mine', { block: 'any_log', count: needLogs, radius: 32, dry: true, timeoutSeconds: 60 })
    if (typeof refresh === 'function') await refresh()
    if (died || strategyInterrupted) return
  }
  // W5-3b: перед глубоким спуском к -54 переплавить >= 3 raw_iron и сделать железную кирку (быстрее и не стопорится на gold/diamond руде).
  if (!died && !strategyInterrupted && typeof spares === 'function') await spares(300)
  if (died || strategyInterrupted) return
  // W24 (w23-l3-fullrun slot-3): never loop 3x descend + 3x tunnel bare-handed on deepslate with 0 pickaxes!
  if (!have(/_pickaxe$/) && (sit.pickLeft ?? 0) <= 0) {
    log('литьё глубоко: кирки нет и скрафтить не из чего — выхожу наверх за деревом')
    if (!sit.surface && dim() === 'overworld' && typeof toSurface === 'function') await toSurface()
    return
  }
  if (!deepLava && heardLava) {
    const lv = await toHeardLava()
    if (died || strategyInterrupted) return
    if (lv && !isBadDeepLava(lv)) { setDeepLava(lv); log(`литьё: лава по слуху у ${lv.x},${lv.y},${lv.z} — лью здесь, без спуска к ${DEEP_Y}`) }
  }
  for (let k = 0; k < 3 && !deepLava && y() > DEEP_Y + 3 && !died && !strategyInterrupted; k++) {
    const startY = y()
    log(`литьё глубоко: ${k ? 'спуск ещё раз' : 'лавы поверху не вижу'} — вниз к ${DEEP_Y} (водоносная лава ниже −54)`)
    let descStop = null
    try {
      descStop = await descend(DEEP_Y, { stopAtLava: true })
    } catch (e) {
      if (e && e.stopCampaign) throw e
      log(`литьё глубоко: спуск к ${DEEP_Y} прервался (${String((e && e.message) || e).slice(0, 120)}) — обход вбок`)
    }
    // W198 (w197-l3/s2@40.5m): if descend() aborted on TACTICAL/mobs/low HP, return cleanly so the main loop
    // heals & clears threats instead of immediately firing tunnel() or dig_down(depth:12) straight into cave mobs!
    if (descStop === 'interrupted' || descStop === 'mobBlocked' || died || strategyInterrupted ||
        (sit.foes ?? 0) > 0 || (state.health ?? 20) < 16) return
    if (descendLava && !isBadDeepLava(descendLava) && (descendLava.y ?? 64) < 50) setDeepLava(descendLava)
    if (y() <= DEEP_Y + 12 || deepLava || died || strategyInterrupted) break
    if (startY - y() < 2) {
      const sh = await act('tunnel', { direction: ['east', 'south', 'west'][k % 3], length: 8, torchEvery: have('torch') ? 8 : 0, timeoutSeconds: 90 })
      if (tacticalStop(sh)) return
    }
  }
  if (died || strategyInterrupted) return
  if (!deepLava && known.lava && near3(known.lava, 10) && !isBadDeepLava(known.lava)) setDeepLava(known.lava)
  if (!deepLava && y() > DEEP_Y && y() <= DEEP_Y + 12) {
    for (const dDir of ['north', 'east', 'south', 'west']) {
      const beforeY = y()
      const d = await act('dig_down', { mode: 'stairs', depth: Math.round(y() - DEEP_Y), direction: dDir, torchEvery: have('torch') ? 8 : 0, timeoutSeconds: 120 })
      if (tacticalStop(d)) return
      const lv = await stopLava(d)
      if (lv && !isBadDeepLava(lv)) { setDeepLava(lv); break }
      if (died || strategyInterrupted || y() <= DEEP_Y + 1 || y() < beforeY - 1) break
    }
  }
  if (died || strategyInterrupted) return
  if (!deepLava && y() > DEEP_Y + 12) { log(`литьё глубоко: спуск встал на y ${Math.round(y())}`); return }
  if (deepLava && !near3(deepLava, 6)) {
    log(`литьё глубоко: к известной лаве ${deepLava.x},${deepLava.y},${deepLava.z}`)
    const g = await act('goto', { x: deepLava.x, y: deepLava.y + 1, z: deepLava.z, range: 3, timeoutSeconds: 90 })
    if (tacticalStop(g)) return
    if (!near3(deepLava, 8)) { deepBad.push(deepLava); setDeepLava(null) }
  }
  const dirs = ['north', 'east', 'south', 'west']
  const triedDirs = new Set<number>()
  let dir = ((deepCast as any)._dirOffset || 0) % 4
  ;(deepCast as any)._dirOffset = (dir + 1) % 4
  const nextDir = (cur: number) => {
    triedDirs.add(cur)
    for (let step = 1; step <= 4; step++) {
      const cand = (cur + step) % 4
      if (!triedDirs.has(cand)) return cand
    }
    triedDirs.clear()
    return (cur + 1) % 4
  }
  let cobbleTried = false
  let lastHeard = null
  let hearOff = 0
  let upTried = 0
  let straightRun = 0
  let lastDeepListen: { x: number; y: number; z: number } | null = null
  const steppedUpAt = new Set<string>()
  const shoreShiftedAt = new Set<string>()
  const twoBucketRetriedAt = new Set<string>()
  const deepStartMs = typeof gameClock !== 'undefined' && typeof gameClock.now === 'function' ? gameClock.now() : 0
  const deepStartPos = state.pos ? { x: state.pos.x, z: state.pos.z } : null
  for (let i = 0; i < 10 && !known.portal && !died; i++) {
    if (i > 0 && !(deepLava && near3(deepLava, 8)) && deepStartMs > 0 && typeof gameClock !== 'undefined' &&
        typeof gameClock.now === 'function' && gameClock.now() - deepStartMs >= 360000) {
      log('литьё глубоко: бюджет 6 мин на штреки у −54 исчерпан — завершаю заход')
      break
    }
    await recoverGuard()
    if (died) return
    await unclutter()
    await spares(200)
    // W31 (w30-l3-fullrun slot-1): upgrade wooden_pickaxe to stone_pickaxe as soon as cobble+sticks allow at y=-54,
    // even if multiple wooden pickaxes keep pickLeft >= 200.
    if (!died && !strategyInterrupted && typeof craft === 'function' && !have(pickStoneRe) && have(COBBLE) >= 3) {
      if (have('stick') < 2 && typeof sticks === 'function') { await sticks(2); if (typeof refresh === 'function') await refresh() }
      if (have('stick') >= 2) {
        await craft('stone_pickaxe')
        if (typeof refresh === 'function') await refresh()
      }
    }
    if ((sit.pickLeft ?? 0) < 45 && have('stick') < 2 && have(/_planks$/) < 2 && !have(LOGS)) {
      log(`литьё глубоко: кирка на исходе (${sit.pickLeft ?? 0}), дерева на палки нет — выхожу для пополнения`)
      return
    }
    if (deepLava && near3(deepLava, 8)) {
      if (!have('water_bucket') && have(/^bucket$/)) {
        const lavaKeep = deepLava
        log('литьё глубоко: лава рядом, ведро воды пустое — вода штреками отсюда')
        await deepWater()
        if (died) return
        if (!have('water_bucket')) {
          setWaterDeepFailAt(gameClock.now())
          log('литьё глубоко: воды у дна не нашёл — заход кончаю, без повторных штреков')
          return
        }
        if (!near3(lavaKeep, 8)) await act('goto', { x: lavaKeep.x, y: lavaKeep.y + 1, z: lavaKeep.z, range: 3, timeoutSeconds: 90 })
        setDeepLava(lavaKeep)
      }
      let r = await castForKit({ mode: 'cast', windows: true, hint: deepLava, maxDig: 64, keep: 8, radius: 12, timeoutSeconds: 540 })
      if (tacticalStop(r) || died || strategyInterrupted) return
      await readMemory()
      if (known.portal && !died) { await ensurePreNetherKit(); return }
      if (died) return
      if (process.env.ND_OW_KIT_FRAME !== '0' && r.detail?.retryBlocked) { log('литьё глубоко: причина отказа не изменилась — возвращаю выбор плану'); return }
      let why = String((r.detail && r.detail.stopped) || r.error || '')
      const needWhat = String((r.detail && r.detail.need && r.detail.need.what) || '')
      if (/cobblestone|stone/.test(needWhat) && !cobbleTried) {
        cobbleTried = true
        await act('tunnel', { direction: dirs[(dir + 2) % 4], length: 8, torchEvery: 0, timeoutSeconds: 90 })
        continue
      }
      if (r.detail && r.detail.need) { log(`литьё глубоко: не хватает ${JSON.stringify(r.detail.need)}`); return }
      let castProgress = Array.isArray(r.detail?.cast) ? r.detail.cast.length : 0
      // W63 (w62-l3-fullrun s3@93->98m, s4@21m/37m, s1@30m/39m): after 1-bucket castForKit fails on y=-54
      // shore/pillar geometry, craft a 2nd bucket from carried iron (if >=3) and immediately run 2-bucket window cast!
      const lk = `${Math.round(deepLava.x / 8)},${Math.round(deepLava.z / 8)}`
      const realBuckets = (Number(state.inventory?.water_bucket) || 0) + (Number(state.inventory?.bucket) || 0) + (Number(state.inventory?.lava_bucket) || 0)
      const shoreOrPillarFail = /места на берегу нет|лавы со столба не достать|лавы в досягаемости нет|не встал на берег|пол берега/i.test(why)
      const realIron = (Number(state.inventory?.iron_ingot) || 0) + (Number(state.inventory?.raw_iron) || 0)
      if (shoreOrPillarFail && !twoBucketRetriedAt.has(lk) && !(sit.foes > 0)) {
        let bucketsNow = realBuckets
        if (bucketsNow < 2 && realIron >= 3) {
          if ((Number(state.inventory?.iron_ingot) || 0) < 3 && typeof smeltAll === 'function') {
            await smeltAll('raw_iron', 'iron_ingot', { max: 3 - (Number(state.inventory?.iron_ingot) || 0) })
            if (typeof refresh === 'function') await refresh()
          }
          if (!died && !strategyInterrupted && (Number(state.inventory?.iron_ingot) || 0) >= 3 && typeof craft === 'function') {
            await craft('bucket')
            if (typeof refresh === 'function') await refresh()
          }
          if (died || strategyInterrupted) return
          bucketsNow = (Number(state.inventory?.water_bucket) || 0) + (Number(state.inventory?.bucket) || 0) + (Number(state.inventory?.lava_bucket) || 0)
        }
        if (bucketsNow >= 2) {
          twoBucketRetriedAt.add(lk)
          log('литьё глубоко: два ведра на руках — повторяю литьё с окнами (2 ведра) на этом же озере')
          r = await act('portal', { mode: 'cast', windows: true, maxDig: 64, keep: 8, radius: 12, timeoutSeconds: 540 })
          if (tacticalStop(r) || died || strategyInterrupted) return
          await readMemory()
          if (known.portal && !died) { await ensurePreNetherKit(); return }
          if (died) return
          why = String((r.detail && r.detail.stopped) || r.error || '')
          castProgress = Array.isArray(r.detail?.cast) ? r.detail.cast.length : 0
        }
      }
      // W188 (w187-l3 s3@88m: cast poured 7/10 obsidian then stopped on "лава кончилась" while carrying
      // obsidian×6 + diamond_pickaxe + flint_and_steel -> abandoned frame and starved into 110m WATCHDOG!):
      // when partial cast + carried obsidian >= 10 with a diamond/netherite pickaxe and lighter, harvest the
      // remaining obsidian directly from the poured frame and build+light the portal on the spot!
      if (!died && !strategyInterrupted && !known.portal && castProgress > 0 && lighter() &&
          have(/^(diamond|netherite)_pickaxe$/) > 0 && have('obsidian') + castProgress >= 10) {
        const needObs = Math.max(0, 10 - have('obsidian'))
        log(`литьё глубоко: отлито ${castProgress}/10 и в рюкзаке ${have('obsidian')} обсидиана (есть алмазная кирка) — добираю ${needObs} обсидиана из рамы и строю портал на месте`)
        if (needObs > 0) {
          await act('mine', { block: 'obsidian', count: needObs, radius: 16, dry: true, timeoutSeconds: 120 })
          if (typeof refresh === 'function') await refresh()
        }
        if (!died && !strategyInterrupted && have('obsidian') >= 10) {
          const rb = await act('portal', { mode: 'build', timeoutSeconds: 180 })
          if (typeof readMemory === 'function') await readMemory()
          if ((known.portal || (rb && rb.detail && rb.detail.lit)) && !died) {
            if (typeof ensurePreNetherKit === 'function') await ensurePreNetherKit()
            return
          }
        }
      }
      // W63 (w62-l3-fullrun s4@21m "всего 8", s4@37m "всего 9", s1@30m "всего 8") + W77 (w76-l3-fullrun slot-1@25.3m):
      // on a near-miss aquifer shore (5–9 sources reachable from a narrow tunnel mouth), shift once laterally via a safe
      // 6-bl. tunnel perpendicular to lava (built-in lava-edge stop, NEVER explore(surface:false) into y=-57 lava!).
      if (castProgress === 0 && /места на берегу нет:.*всего\s+[5-9]\b/.test(why)) {
        if (!shoreShiftedAt.has(lk)) {
          shoreShiftedAt.add(lk)
          const posBefore = state.pos && { x: state.pos.x, z: state.pos.z }
          const perpDir = dirs[(dir + 1) % 4]
          log(`литьё глубоко: у озера почти хватает источников (5–9/10) — смещаюсь безопасным боковым штреком (${perpDir}) вдоль берега`)
          const sh = await act('tunnel', { direction: perpDir, length: 6, torchEvery: 0, timeoutSeconds: 45 })
          if (tacticalStop(sh) || died || strategyInterrupted) return
          if (posBefore && state.pos && Math.hypot(state.pos.x - posBefore.x, state.pos.z - posBefore.z) >= 2) {
            continue
          }
        }
      }
      const unmineableObsidian = /obsidian.*нужна кирка получше|для obsidian нужна кирка/i.test(why) &&
        !have(/^(diamond|netherite)_pickaxe$/)
      const unmineableFrame = castProgress === 0 && (unmineableObsidian ||
        /лавы со столба не достать|лавы в досягаемости нет|не встал на берег|пол берега.*не встал/i.test(why) ||
        (/нужна кирка получше|расчистка верха:.*кирк/i.test(why) && !have(/^(iron|diamond|netherite)_pickaxe$/)))
      if (unmineableFrame || /не вижу лавы|лава кончилась|места под раму|места на берегу нет|лава далеко|расчистить место/.test(why)) {
        log(`литьё глубоко: у лавы ${deepLava.x},${deepLava.y},${deepLava.z} не вышло (${why.slice(0, 120)}) — штрек дальше`)
        deepBad.push(deepLava)
        setDeepLava(null)
        dir = nextDir(dir)
        // W27 (w26-l3-fullrun slot-4@44m): suppress listen:16 for 2 legs so sound from the just-blacklisted lava
        // doesn't immediately steer the next tunnel straight back into it.
        hearOff = Math.max(hearOff, 2)
        lastHeard = null
      }
      continue
    }
    setDeepLava(null)
    // W17 (Slot 4): if a high-Y deepLava (e.g. dried 1-source surface/ruin pool at y=65) failed,
    // NEVER dig 32-block horizontal tunnels at y > DEEP_Y+12! Descend to DEEP_Y (-54) first.
    if (y() > DEEP_Y + 12) {
      log(`литьё глубоко: лава выше (y ${Math.round(y())}) не подошла — спускаюсь к ${DEEP_Y} вместо штреков наверху`)
      try {
        await descend(DEEP_Y, { stopAtLava: true })
      } catch (e: any) {
        if (e && e.stopCampaign) throw e
        log(`литьё глубоко: спуск к ${DEEP_Y} прервался (${String((e && e.message) || e).slice(0, 120)}) — возвращаю управление`)
        return
      }
      if (descendLava && !isBadDeepLava(descendLava) && (descendLava.y ?? 64) < 50) { setDeepLava(descendLava); continue }
      if (died || strategyInterrupted) return
      if (y() > DEEP_Y + 12) { log(`литьё глубоко: спуск к ${DEEP_Y} встал на y ${Math.round(y())}`); return }
    }
    if (y() > DEEP_Y && y() <= DEEP_Y + 12) {
      const dd = await act('dig_down', { mode: 'stairs', depth: Math.round(y() - DEEP_Y), torchEvery: 0, timeoutSeconds: 90 })
      if (tacticalStop(dd)) return
    }
    if (y() < DEEP_Y - 0.5) {
      const up = await act('tunnel', { direction: 'up', length: 8, toY: DEEP_Y, timeoutSeconds: 40 })
      if (tacticalStop(up)) return
    }
    if (died || strategyInterrupted) return
    let len = 24
    let soundDirection = false
    // W4-4a: слушать лаву в deepCast только у целевого горизонта (<= DEEP_Y + 20) и не чаще раза на 12 бл. горизонтали / 8 бл. глубины.
    // W187 (w186-l3 s2@39..40m): after a short heard-lava tunnel (e.g. 13 bl. -> pack(tidy) stepped 3 bl. back = 10 bl. < 12),
    // use an 8-bl. threshold when actively tracking lastHeard so we re-listen right over the lava instead of walking 225 bl. past it!
    const listenStep = lastHeard ? 8 : 12
    const movedForListen = !lastDeepListen || !state.pos ||
      Math.hypot(state.pos.x - lastDeepListen.x, state.pos.z - lastDeepListen.z) >= listenStep ||
      Math.abs(state.pos.y - lastDeepListen.y) >= 8
    if (OW_HEAR && hearOff > 0) hearOff--
    else if (OW_HEAR && y() <= DEEP_Y + 20 && movedForListen) {
      const h = await act('portal', { mode: 'cast', listen: 16, timeoutSeconds: 30 })
      if (state.pos) lastDeepListen = { x: state.pos.x, y: state.pos.y, z: state.pos.z }
      let heard = h.detail && Array.isArray(h.detail.heard) && h.detail.heard[0]
      const OPP = { east: 'west', west: 'east', north: 'south', south: 'north' }
      const flip = heard && lastHeard && OPP[lastHeard.dir] === heard.dir && near3(lastHeard.at, 16)
      if (heard && (heard.above || flip) && upTried < 2 && state.pos) {
        upTried++
        const v = { east: [1, 0], west: [-1, 0], south: [0, 1], north: [0, -1] }[heard.dir]
        const flat = heard.flat || 0
        const dy = Number.isFinite(heard.height) ? heard.height : (heard.below ? -1 : 1) * Math.round(Math.sqrt(Math.max(0, (heard.dist || 0) ** 2 - flat ** 2)))
        const T = { x: Math.round(state.pos.x + v[0] * flat), y: Math.round(state.pos.y + 1.62 + dy), z: Math.round(state.pos.z + v[1] * flat) }
        log(`литьё глубоко: слышу лаву ${heard.dir}, ~${heard.dist} бл.${heard.above ? ', выше' : heard.below ? ', ниже' : ''}${flip ? ' (сторона сменилась — она между концами штрека)' : ''} — к ней ~${T.x},${T.y},${T.z}`)
        await act('goto', { x: T.x, y: T.y + 1, z: T.z, range: 3, timeoutSeconds: 45 })
        if (died) return
        const o2 = await act('observe', { radius: 32 })
        const sv = (Array.isArray(o2.detail && o2.detail.blocks) ? o2.detail.blocks : []).find(b => b && b.name === 'lava' && b.nearest)
        if (sv && !cavesFoes(o2) && !deepBad.some(b => Math.hypot(b.x - sv.nearest.x, b.y - sv.nearest.y, b.z - sv.nearest.z) < 6)) {
          setDeepLava(sv.nearest)
          log(`литьё глубоко: вижу лаву ${deepLava.x},${deepLava.y},${deepLava.z} (по слуху)`)
          continue
        }
        log('литьё глубоко: по слуху не дошёл/не увидел — слух молчит два штрека, штрек в новую сторону')
        hearOff = 2
        lastHeard = null
        dir = (dirs.indexOf(heard.dir) + 1) % 4
        heard = null
        if (y() > DEEP_Y && y() <= DEEP_Y + 12) await act('dig_down', { mode: 'stairs', depth: Math.round(y() - DEEP_Y), torchEvery: 0, timeoutSeconds: 90 })
      }
      else if (heard && (heard.above || flip)) {
        hearOff = 2
        lastHeard = null
        dir = (dirs.indexOf(heard.dir) + 1) % 4
        heard = null
      }
      if (heard && dirs.includes(heard.dir)) {
        soundDirection = true
        lastHeard = { dir: heard.dir, at: { ...state.pos } }
        dir = dirs.indexOf(heard.dir)
        len = Math.max(4, Math.min(32, (heard.flat || 0) + 3))
        log(`литьё глубоко: слышу лаву — ${heard.dir}, ~${heard.dist} бл.${heard.below ? ', ниже' : heard.above ? ', выше' : ''}`)
        if (heard.below && (heard.flat || 0) <= 2 && y() > DEEP_Y + 0.5) {
          const sh = await act('tunnel', { direction: 'down', length: Math.max(1, Math.min(8, heard.dist + 1, Math.floor(y() - DEEP_Y))), timeoutSeconds: 60 })
          const lv = await stopLava(sh)
          if (lv) { setDeepLava(lv); log(`литьё глубоко: колодец встал у лавы ${lv.x},${lv.y},${lv.z}`); continue }
        }
        if (heard.below && (heard.flat || 0) > 2 && y() > DEEP_Y + 1.5) {
          const dy = Number.isFinite(heard.height) ? Math.abs(heard.height) : Math.round(Math.sqrt(Math.max(0, (heard.dist || 0) ** 2 - (heard.flat || 0) ** 2)))
          const st = await act('dig_down', { mode: 'stairs', depth: Math.max(1, Math.min(8, dy + 1, Math.floor(y() - DEEP_Y))), direction: heard.dir, torchEvery: 0, timeoutSeconds: 120 })
          const lv = await stopLava(st)
          if (lv) { setDeepLava(lv); log(`литьё глубоко: лесенка встала у лавы ${lv.x},${lv.y},${lv.z}`); continue }
        }
      }
    }
    const tunnelStart = state.pos && { ...state.pos }
    const survey = known.tunnelSurvey
    if (survey && !soundDirection && tunnelStart) dir = dirs.indexOf(survey.heading(tunnelStart, dirs[dir], len))
    const t = await act('tunnel', { direction: dirs[dir], length: len, torchEvery: have('torch') ? 8 : 0, timeoutSeconds: 300 })
    if (died || strategyInterrupted || tacticalStop(t)) return
    if (tunnelStart) survey?.record(tunnelStart, state.pos, dirs[dir])
    if (t.detail?.stopped && typeof leaveWardenAtLava === 'function' && await leaveWardenAtLava(tunnelStart)) return
    if (await mobInTheWay(t)) {
      // W33 (w32-l3-fullrun slot-1@49.1m): if tunnel stopped immediately (walked=0) on a close zombie/spider
      // and mobInTheWay did not clear it (e.g. corner occlusion -> wait(3)), fight or rotate direction instead of looping!
      const mobWhy = String((t.detail && t.detail.stopped) || '')
      if (!died && !(t.detail && t.detail.walked > 0) && /(zombie|spider|husk)/i.test(mobWhy)) {
        if (sit.armed && (state.health ?? 20) >= 12) {
          await act('fight', { timeoutSeconds: 20, retreatAtHealth: 8 })
        }
        dir = nextDir(dir)
      }
      continue
    }
    const why = String((t.detail && t.detail.stopped) || t.error || '')
    if (t.status === 'failed' && !((t.detail && t.detail.walked) > 0)) { log(`литьё глубоко: штрек на ${dirs[dir]} не идёт (${why.slice(0, 80)}) — поворачиваю`); dir = nextDir(dir); hearOff = Math.max(hearOff, 1); lastHeard = null; continue }
    const p = /лава на (-?\d+),(-?\d+),(-?\d+)/.test(why) ? await stopLava(t) : null
    let probeOpened = false
    if (p) {
      if (!isBadDeepLava(p)) { setDeepLava(p); log(`литьё глубоко: штрек встал у лавы ${p.x},${p.y},${p.z}`); continue }
    } else if (/лава (?:у|на) .*снизу/.test(why) && y() <= DEEP_Y + 0.5 && state.pos) {
      // W11-2: tunnel at y=-54 stopped 1 block short of y=-55 aquifer lava ("в 1 впереди снизу") behind a solid wall.
      // Step up 1 block to y=-53 and probe 4 blocks forward to expose the lava cavern to honest LOS observe!
      const stepKey = `${Math.floor(state.pos.x)},${Math.floor(state.pos.z)}:${dirs[dir]}`
      if (!steppedUpAt.has(stepKey)) {
        steppedUpAt.add(stepKey)
        const up = await act('tunnel', { direction: 'up', length: 1, timeoutSeconds: 20 })
        if (died || strategyInterrupted || tacticalStop(up)) return
        const peek = await act('tunnel', { direction: dirs[dir], length: 4, torchEvery: have('torch') ? 8 : 0, timeoutSeconds: 45 })
        if (died || strategyInterrupted || tacticalStop(peek)) return
        if (typeof leaveWardenAtLava === 'function' && await leaveWardenAtLava(tunnelStart)) return
        // W130/s6: первый штрек встал, но верхний открыл обзор. Проверяем его до поворота на 24 блока.
        probeOpened = peek.detail?.walked > 0 || peek.detail?.dug > 0
        if (probeOpened && lastHeard?.dir === dirs[dir] && near3(lastHeard.at, 16)) lastDeepListen = null
      }
    }
    const wetHere = /вода на (-?\d+),(-?\d+),(-?\d+)/.exec(why)
    if (wetHere && !have('water_bucket') && have(/^bucket$/)) {
      await act('portal', { mode: 'cast', waterHint: { x: +wetHere[1], y: +wetHere[2], z: +wetHere[3] }, timeoutSeconds: 120 })
      if (have('water_bucket')) log(`литьё глубоко: вода у штрека ${wetHere[1]},${wetHere[2]},${wetHere[3]} — ведро полное`)
    }
    if (!probeOpened && t.detail && t.detail.stopped && !(t.detail.walked > 0) && !(t.detail.dug > 0)) { dir = nextDir(dir); hearOff = Math.max(hearOff, 2); lastHeard = null; continue }
    if (!lighter() && !have('flint')) await act('mine', { block: 'gravel', dry: true, count: 6, radius: 16, timeoutSeconds: 45 })
    if (!lighter() && have('flint') && have('iron_ingot')) await craft('flint_and_steel')
    const o = await act('observe', { radius: 48 })
    const seen = (Array.isArray(o.detail && o.detail.blocks) ? o.detail.blocks : []).find(b => b && b.name === 'lava' && b.nearest)
    if (seen && cavesFoes(o)) log(`литьё глубоко: лава ${seen.nearest.x},${seen.nearest.y},${seen.nearest.z} видна, но рядом ${cavesFoes(o)} — мимо`)
    if (seen && !cavesFoes(o) && !deepBad.some(b => Math.hypot(b.x - seen.nearest.x, b.y - seen.nearest.y, b.z - seen.nearest.z) < 6)) {
      setDeepLava(seen.nearest)
      log(`литьё глубоко: вижу лаву ${deepLava.x},${deepLava.y},${deepLava.z}`)
      if (!near3(deepLava, 8)) await act('goto', { x: deepLava.x, y: deepLava.y + 1, z: deepLava.z, range: 4, timeoutSeconds: 90 })
      if (!near3(deepLava, 10)) { log('литьё глубоко: к видимой лаве не дошёл — штрек дальше'); deepBad.push(deepLava); setDeepLava(null) }
      continue
    }
    // W31 (w30-l3-fullrun slot-1): if tunnel hit an unmineable block (obsidian frame / deepslate_redstone_ore),
    // rotate away AND silence lava hearing for 2 legs so listen:16 doesn't immediately steer back into the same block.
    if (/нужна кирка получше|кирки.*нет/i.test(why)) {
      log(`литьё глубоко: штрек на ${dirs[dir]} упёрся в непробиваемый блок (${why.slice(0, 70)}) — поворачиваю и глушу слух`)
      dir = nextDir(dir)
      hearOff = Math.max(hearOff, 2)
      lastHeard = null
      continue
    }
    if (why) { dir = nextDir(dir); straightRun = 0 }
    else {
      // W183 (w182-l3 s2@130..137m): rotate 90 deg after >=72 bl. straight without lava so deepCast sweeps 2D
      // instead of digging 108+ blocks straight south in one barren line!
      straightRun += Math.max(0, Number(t.detail?.walked) || 0)
      if (straightRun >= 72) { dir = nextDir(dir); straightRun = 0 }
    }
  }
  if (known.portal) {
    ;(deepCast as any)._dryRuns = 0
  } else if (!died && !strategyInterrupted && dim() === 'overworld' && y() <= DEEP_Y + 12) {
    // W33 (w32-l3-fullrun slot-3@139.1m WATCHDOG:cast) + W63 (w62-l3-fullrun s1/s3/s4 50–80m underground trap):
    // surface to check/relocate for surface lava after 2 dry passes OR after >=5 real game minutes spent underground
    // without casting a portal during daytime (!sit.night).
    // W187 (w186-l3 s2@46m & 69m): when well-supplied at y=-54 (water + lighter + picks + food, no known sky lava)
    // and actively sweeping new aquifer rock (>=40 bl.), do NOT yo-yo climb 118 bl. up after pass 1 only for
    // DeepLavaPortal to dive right back down at the same X,Z! Keep sweeping y=-54 until dryRuns >= 3 (or low supplies/stalled).
    const dryRuns = ((deepCast as any)._dryRuns || 0) + 1
    ;(deepCast as any)._dryRuns = dryRuns
    const deepElapsedMs = deepStartMs > 0 && typeof gameClock !== 'undefined' && typeof gameClock.now === 'function'
      ? gameClock.now() - deepStartMs : 0
    const deepSwept = deepStartPos && state.pos ? Math.hypot(state.pos.x - deepStartPos.x, state.pos.z - deepStartPos.z) : 0
    const deepModeOrHeard = process.env.ND_OW_DEEP_LAVA === '1' || !!lastHeard
    const hasFoodDeep = (typeof FOOD !== 'undefined' && have(FOOD) > 0) || (state.food ?? 20) >= 12
    const wellSuppliedDeep = have('water_bucket') > 0 && !!lighter() &&
      (have(pickStoneRe) >= 2 || (sit.pickLeft ?? 0) >= 150) &&
      hasFoodDeep &&
      !(typeof skyLavaSeen !== 'undefined' && skyLavaSeen && !skyLavaSeen.hint)
    const keepSweepingDeep = deepModeOrHeard && wellSuppliedDeep && deepSwept >= 40 && dryRuns < 3
    const timedOutDay = deepElapsedMs >= 300000 && !sit.night && !keepSweepingDeep
    if ((dryRuns >= (keepSweepingDeep ? 3 : 2) || timedOutDay) && !sit.surface && typeof toSurface === 'function') {
      ;(deepCast as any)._dryRuns = 0
      log(timedOutDay
        ? `литьё глубоко: ${Math.round(deepElapsedMs / 60000)} мин на глубине без портала днём — поднимаюсь наверх для поиска/смены сектора`
        : 'литьё глубоко: сухие проходы на глубине без лавы — поднимаюсь наверх для смены сектора')
      await toSurface()
    }
  }
}
const surfaceShaftNear = () => !!surfaceShaft && !!state.pos && dim() === 'overworld' && Math.hypot(surfaceShaft.x - state.pos.x, surfaceShaft.z - state.pos.z) <= 64 && y() < surfaceShaft.top - 8 && Math.abs(y() - surfaceShaft.bottom) <= 3
async function waterViaShaft () {
  const S = surfaceShaft
  if (!S || have('water_bucket') || !have(/^bucket$/)) return false
  if (have(COBBLE) + have(/^(dirt|andesite|diorite|granite|tuff|cobbled_deepslate)$/) < S.top - S.bottom + 4) { log('вода: на подъём колодцем не хватит блоков'); return false }
  log(`вода: штреками нет — поднимаюсь своим колодцем ${S.x},${S.z} (${S.bottom} → ${S.top}), поверху черпаю`)
  await toShaftColumn(S)
  await refresh()
  if (!state.pos || Math.floor(state.pos.x) !== S.x || Math.floor(state.pos.z) !== S.z) { log('вода: до низа колодца не дошёл'); setSurfaceShaft(null); return false }
  const up = await act('tunnel', { direction: 'up', length: 96, toY: S.top, timeoutSeconds: 150 })
  if (died) return false
  await refresh()
  if (y() < S.top - 2) { log(`вода: подъём колодцем встал на y ${Math.round(y())} (${String((up.detail && up.detail.stopped) || up.error || '').slice(0, 80)})`); setSurfaceShaft(null); return false }
  setSurfaceShaft(null) // колонна теперь забита столбом
  await act('bucket', { fluid: 'water', radius: 32 })
  if (!have('water_bucket') && shaftWaterSeen && Math.hypot(shaftWaterSeen.x - state.pos.x, shaftWaterSeen.z - state.pos.z) > 4) {
    await act('goto', { x: shaftWaterSeen.x, z: shaftWaterSeen.z, range: 3, timeoutSeconds: 45, surface: 'strict' })
    await act('bucket', { fluid: 'water', radius: 16 })
  }
  if (!have('water_bucket')) await act('bucket', { fluid: 'water', radius: 32 })
  log(have('water_bucket') ? 'вода: ведро полное (поверху у колодца)' : 'вода: поверху у колодца не набралась')
  return have('water_bucket') > 0
}
async function deepWater ({ legs = 5 } = {}) {
  const dirs = ['north', 'east', 'south', 'west']
  const triedDirs = new Set<number>()
  let dir = ((deepCast as any)._dirOffset || 0) % 4
  ;(deepCast as any)._dirOffset = (dir + 1) % 4
  const nextDir = (cur: number) => {
    triedDirs.add(cur)
    for (let step = 1; step <= 4; step++) {
      const cand = (cur + step) % 4
      if (!triedDirs.has(cand)) return cand
    }
    triedDirs.clear()
    return (cur + 1) % 4
  }
  if (knownWater && state.pos && Math.hypot(knownWater.x - state.pos.x, knownWater.y - state.pos.y, knownWater.z - state.pos.z) <= 64) {
    const kw = knownWater
    log(`вода глубоко: к известной ${kw.x},${kw.y},${kw.z}`)
    if (Math.hypot(kw.x - state.pos.x, kw.y - state.pos.y, kw.z - state.pos.z) > 4) await act('goto', { x: kw.x, y: kw.y, z: kw.z, range: 3, timeoutSeconds: 90 })
    await act('bucket', { fluid: 'water', radius: 16 })
    if (!have('water_bucket')) await act('portal', { mode: 'cast', waterHint: kw, timeoutSeconds: 120 })
    if (have('water_bucket')) { log('вода глубоко: ведро полное (известная вода)'); return true }
    setKnownWater(null)
  }
  for (let i = 0; i < legs && !have('water_bucket') && !died; i++) {
    await recoverGuard()
    if (died) return false
    const r = await act('bucket', { fluid: 'water', radius: 32 })
    if (have('water_bucket')) break
    if (r.detail && r.detail.need) return false
    await unclutter()
    await spares(120)
    let len = 32
    let soundDirection = false
    if (OW_HEAR) {
      const h = await act('portal', { mode: 'cast', listen: 16, fluid: 'water', timeoutSeconds: 30 })
      const heard = h.detail && Array.isArray(h.detail.heard) && h.detail.heard[0]
      if (heard && dirs.includes(heard.dir)) { soundDirection = true; dir = dirs.indexOf(heard.dir); len = Math.max(4, Math.min(32, (heard.flat || 0) + 3)); log(`вода глубоко: слышу ручей — ${heard.dir}, ~${heard.dist} бл.`) }
    }
    const from = state.pos && { ...state.pos }
    const survey = known.tunnelSurvey
    if (survey && !soundDirection && from) dir = dirs.indexOf(survey.heading(from, dirs[dir], len))
    const t = await act('tunnel', { direction: dirs[dir], length: len, torchEvery: have('torch') ? 8 : 0, timeoutSeconds: 300 })
    if (died) return false
    if (from) survey?.record(from, state.pos, dirs[dir])
    if (await mobInTheWay(t)) {
      // W33 (w32-l3-fullrun slot-1@49.1m): if tunnel stopped immediately (walked=0) on a close zombie/spider
      // and mobInTheWay did not clear it (e.g. corner occlusion -> wait(3)), fight or rotate direction instead of looping!
      const mobWhy = String((t.detail && t.detail.stopped) || '')
      if (!died && !(t.detail && t.detail.walked > 0) && /(zombie|spider|husk)/i.test(mobWhy)) {
        if (sit.armed && (state.health ?? 20) >= 12) {
          await act('fight', { timeoutSeconds: 20, retreatAtHealth: 8 })
        }
        dir = nextDir(dir)
      }
      continue
    }
    if (OW_HEAR && !known.portal) await listenForLava('штрек за водой')
    const why = String((t.detail && t.detail.stopped) || t.error || '')
    const wet = /вода на (-?\d+),(-?\d+),(-?\d+)/.exec(why)
    if (wet) {
      const hint = { x: +wet[1], y: +wet[2], z: +wet[3] }
      let w = await act('portal', { mode: 'cast', waterHint: hint, timeoutSeconds: 120 })
      if (!have('water_bucket') && /не вижу источника/.test(String((w.detail && w.detail.stopped) || ''))) {
        const closer = await act('tunnel', { direction: dirs[dir], length: 3, torchEvery: 0, timeoutSeconds: 60 })
        if (died) return false
        if (((closer.detail && closer.detail.walked) || 0) > 0) w = await act('portal', { mode: 'cast', waterHint: hint, timeoutSeconds: 120 })
      }
      if (have('water_bucket')) { log(`вода глубоко: окно у ${wet[1]},${wet[2]},${wet[3]} — ведро полное`); break }
      log(`вода глубоко: у ${wet[1]},${wet[2]},${wet[3]} не набралась (${String((w.detail && w.detail.stopped) || w.error || '').slice(0, 160)})`)
    }
    const lava = !deepLava && /лава на (-?\d+),(-?\d+),(-?\d+)/.test(why) ? await stopLava(t) : null
    if (lava) setDeepLava(lava)
    if (why) dir = nextDir(dir)
  }
  return have('water_bucket') > 0
}

async function approachCastLava () {
  if (process.env.ND_OW_KIT_LAVA === '0' || !known.lava || !state.pos || dim() !== 'overworld') return false
  const q = { ...known.lava }, distance = () => Math.hypot(q.x - state.pos.x, (q.y ?? y()) - y(), q.z - state.pos.z)
  // Each repetition requires a shorter three-dimensional route, including actual descent.
  while (!died && !strategyInterrupted && distance() > 4) {
    const before = distance()
    // W9-3: if target lava is UP on the surface (>= 12 blocks above us, y >= 50) while underground, surface first
    // instead of running underground goto { surface: false, descent: false } that can never climb up!
    if (typeof sit !== 'undefined' && !sit.surface && (q.y ?? y()) >= y() + 12 && (q.y ?? 64) >= 50 && typeof toSurface === 'function') {
      await toSurface()
      if (died || strategyInterrupted) return false
      if (distance() < before - 1) continue
    }
    // ND_OW_CAST_SHAFT=1: лава глубоко под ногами (8+) и рядом по горизонтали — колодцем вниз (блок на уровень, чутьё лавы и воды под ногами
    // и сбоку), а не goto с копкой (int9-s22-1: 8 мин «вниз по 4 блока в минуту» к лаве на 55 ниже).
    const deep = y() - (q.y ?? y())
    if (process.env.ND_OW_CAST_SHAFT === '1' && deep > 8 && Math.hypot(q.x - state.pos.x, q.z - state.pos.z) <= 16) {
      if (typeof have === 'function' && !have(/_pickaxe$/)) return false
      const sh = await act('tunnel', { direction: 'down', length: Math.min(64, Math.round(deep - 3)), timeoutSeconds: 180 })
      if (sh.status === 'interrupted' || died || strategyInterrupted) return false
      if (distance() < before - 1) continue
    }
    // W25 (w24-l3-fullrun slot-2@23.2m): ALWAYS pass maxFallHp: 0 on goto toward cave lava so pathfinder
    // never jumps off a 14-block cave ledge straight into the lava pool; if no safe walk exists, fall through to dig_down(maxFallHp:0).
    const yBeforeGoto = y()
    const r = await act('goto', { x: q.x, y: (q.y ?? y()) + 1, z: q.z, range: 3, surface: false, descent: false, maxFallHp: 0, timeoutSeconds: 60 })
    if (r.status === 'interrupted' || died || strategyInterrupted) {
      // W35 (w34-l3-fullrun slot-1@62.1m): if goto toward cave lava pillared upward into gravel and got buried, step sideways immediately!
      if (!died && typeof sit !== 'undefined' && sit.buried) {
        await act('tunnel', { direction: 'east', length: 2, torchEvery: 0, timeoutSeconds: 10 })
      }
      return false
    }
    // W20 (w19-l2-ow slot-4): если goto к подземной лаве увёл нас на 6+ бл. ВВЕРХ и выше самой лавы (y=-27→-3 при лаве y=-24) — обход нерабочий!
    if (y() > (q.y ?? yBeforeGoto) + 6 && y() > yBeforeGoto + 6) return false
    const dx = q.x - state.pos.x, dz = q.z - state.pos.z, lower = y() - q.y
    if (distance() >= before && lower > 4 && Math.hypot(dx, dz) <= 16) {
      if (typeof have === 'function' && !have(/_pickaxe$/)) return false
      const down = await act('dig_down', { mode: 'stairs', depth: Math.min(12, lower - 3),
        direction: Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? 'east' : 'west') : (dz > 0 ? 'south' : 'north'),
        maxFallHp: 0, torchEvery: 0, timeoutSeconds: 90 })
      if (down.status === 'interrupted') return false
    }
    if (died || strategyInterrupted || distance() >= before) return false
  }
  return !died && !strategyInterrupted && distance() <= 4
}

export { deepBad, listenForLava, deepCast, leaveWardenAtLava, surfaceShaftNear, waterViaShaft, deepWater, approachCastLava }

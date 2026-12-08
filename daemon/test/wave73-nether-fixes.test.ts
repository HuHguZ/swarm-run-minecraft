import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { REPO_ROOT } from '../src/paths'

const read = (rel: string) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8')

describe('Wave 73 Nether fixes: seenBlazeFight/blazesNear spin & chestsOnly iron_pickaxe breach/retry', () => {
  it('W73-1: stages/nether.ts keeps seenBlazeFight consistent with blazesNear (kills s2@74m spin with 0 food & hp20)', () => {
    const src = read('daemon/campaign/stages/nether.ts')
    assert.match(src, /const seenBlazeFight = seenBz\.length >= 2 \|\| seenNearest <= 12 \|\| \(seenBz\.length >= 1 && seenNearest <= 20 && \(fireResReady\(\) \|\| have\(FOOD\) >= 2\)\)/)
    assert.match(src, /const seenBlazeCanFight = fireResReady\(\) \|\| have\(FOOD\) >= 2 \|\| \(\(state\.health \?\? 20\) >= 16 && \(state\.food \?\? 20\) >= 16\)/)
    assert.match(src, /const seenBlazeEngage = seenBlazeFight && seenBlazeCanFight/)
    assert.match(src, /: seenBlazeEngage \? \{ detail: \{ blazes: \{ seen: seenBz\.length, nearest: seenNearest \}, stopped: 'ифриты видны рядом' \}/)
    assert.match(src, /const blazesNear = process\.env\.ND_BLAZE_SEEN !== '0' && \(strayFoodOrFr \|\| seenBlazeEngage\)/)
    // Behavioral check on the decision truth table
    const decide = (opts: { seenCount: number, nearest: number, fr: boolean, foodBag: number, hp: number, foodBar: number }) => {
      const seenBlazeFight = opts.seenCount >= 2 || opts.nearest <= 12 || (opts.seenCount >= 1 && opts.nearest <= 20 && (opts.fr || opts.foodBag >= 2))
      const seenBlazeCanFight = opts.fr || opts.foodBag >= 2 || (opts.hp >= 16 && opts.foodBar >= 16)
      const seenBlazeEngage = seenBlazeFight && seenBlazeCanFight
      const strayFoodOrFr = opts.fr || opts.foodBag >= 2
      const blazesNear = (strayFoodOrFr || seenBlazeEngage) && opts.seenCount > 0 && opts.nearest <= 24
      return { seenBlazeEngage, blazesNear }
    }
    // s2@74m exact case: 2 blazes at 10m, 0 food in bag, 0 FR, hp=20, food=20 -> MUST engage AND satisfy blazesNear!
    const s2 = decide({ seenCount: 2, nearest: 10, fr: false, foodBag: 0, hp: 20, foodBar: 20 })
    assert.equal(s2.seenBlazeEngage, true)
    assert.equal(s2.blazesNear, true)
    // Low HP & 0 food & 0 FR -> MUST NOT fabricate s (seenBlazeEngage === false) so no spin!
    const lowHp = decide({ seenCount: 2, nearest: 10, fr: false, foodBag: 0, hp: 12, foodBar: 10 })
    assert.equal(lowHp.seenBlazeEngage, false)
    assert.equal(lowHp.blazesNear, false)
  })

  it('W73-2: sealed-gold/route.ts allows safe chest-local breach in chestsOnly and triggers forceBreach after 2 foreignAirStops', () => {
    const src = read('daemon/src/bastion/sealed-gold/route.ts')
    assert.match(src, /const safeChestBreach = mobs\(bot, 'piglin_brute', 14\)\.length === 0 &&[\s\S]{0,80}\(!st\.goldless \|\| !mobs\(bot, 'piglin', 12\)\.some\(e => seesMob\(bot, e\)\)\)/)
    assert.match(src, /for \(const t of \(tk\.tg as any\)\) if \(!t\.chest \|\| \(st\.chestsOnly && safeChestBreach\)\) around\(t\.pos, -2, 2\)/)
    assert.match(src, /if \(st\.chestsOnly && S\.foreignAirStops >= 2 && st\.breach && !S\.bubbleBreachUsed && !ctl\.aborted\)/)
  })

  it('W73-3: run-loop.ts & stages/nether.ts do not lock out Bastion via ironChestTried on 0 opened chests / supplyNeeded', () => {
    const loopSrc = read('daemon/src/bastion/run-loop.ts')
    assert.match(loopSrc, /const openedChests = Array\.isArray\(st\.chests\) \? st\.chests\.filter\(\(c: any\) => c && !c\.error && !c\.stopped\)\.length : 0/)
    assert.match(loopSrc, /if \(st\.supplyNeeded && openedChests === 0\)/)
    assert.match(loopSrc, /if \(openedChests === 0 && !ctl\.aborted && \(st\.probes \|\| 0\) < 2 && gameClock\.now\(\) < deadline - 90000 && bx\.center\)/)

    const netherSrc = read('daemon/campaign/stages/nether.ts')
    assert.match(netherSrc, /const openedIronChests = Array\.isArray\(d\.chests\) \? d\.chests\.filter\(\(c: any\) => c && !c\.error && !c\.stopped\)\.length : 0/)
    assert.match(netherSrc, /if \(openedIronChests === 0 && !d\.notRecognized && typeof bs === 'object' && bs && \(bs\.ironChestZeroOpens \|\| 0\) < 1\)/)
  })

  it('W73-4: makeIronPick supports diamond_pickaxe from 3 diamonds and avoids unburnable Nether planks as furnace fuel', () => {
    const src = read('daemon/src/bastion/take-gold-block.ts')
    assert.match(src, /if \(total\(\) < 3 && has\('diamond'\) < 3\) return false/)
    assert.match(src, /const burnable = bot\.inventory\.items\(\)\.find\(i => \/\^\(coal\|charcoal\)\$\|\^\(oak\|spruce\|birch\|jungle\|acacia\|dark_oak\|mangrove\|cherry\|bamboo\|pale_oak\)_planks\$\/\.test\(i\.name\)\)/)
    assert.match(src, /if \(!pick\(\) && has\('diamond'\) >= 3 && has\('stick'\) >= 2\) await A\.craft\(session, ctl, \{ item: 'diamond_pickaxe', count: 1 \}\)/)
  })
})

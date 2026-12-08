'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { REPO_ROOT } from '../src/paths'

test('W39-1: sealed-gold/route.ts blacklists offending dug block ck adjacent to foreignAirCell into S.badDigs (before own.has) and drops solid ck from S.own', () => {
  const src = fs.readFileSync(path.join(REPO_ROOT, 'daemon', 'src', 'bastion', 'sealed-gold', 'route.ts'), 'utf8')
  assert.match(src, /const stepMv = r\.path\[ex\.done \?\? 0\]/)
  assert.match(src, /if \(md <= 1\) \{\s*const ck = SL\.key\(cx, cy, cz\)\s*;\(S\.badDigs \|\|= new Set\(\)\)\.add\(ck\)/)
  assert.match(src, /if \(blk && blk\.boundingBox === 'block'\) S\.own\.delete\(ck\)/)
  // Preserve W8-1b and W29-1b contracts
  assert.match(src, /maxNodes: inTunnel \? 4000 : 8000, maxMs: 250/)
  assert.match(src, /const skipTargets = openingTargets\?\.length && openingTargets\.length < tk\.tg\.length \? openingTargets : tk\.tg\.map\(t => t\.k\)/)
})

test('W39-2: fortress spawner/tour legs pass preserveIron:false so BASTION_SEARCH_SUPPLY falls back to open bridge walk, and craftNetherStonePick harvests visible stems', () => {
  const legsSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon', 'src', 'fortress', 'legs.ts'), 'utf8')
  const spawnerSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon', 'src', 'fortress', 'spawner.ts'), 'utf8')
  const tourSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon', 'src', 'fortress', 'tour.ts'), 'utf8')
  const netherSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon', 'campaign', 'stages', 'nether.ts'), 'utf8')

  assert.match(legsSrc, /preserveIron = true/)
  assert.match(legsSrc, /if \(preserveIron === false && !strictCover\)/)
  assert.match(spawnerSrc, /legTo\(session, ctl, tx, tz, deadline, \{ preserveIron: false \}\)/)
  assert.match(tourSrc, /legTo\(session, ctl, leg\.x, leg\.z, deadline, \{ preserveIron: false \}\)/)
  assert.match(netherSrc, /block: 'crimson_stem,warped_stem', count: 2, radius: 24/)
})

test('W39-3: foxhole foxRoof re-drops into fox.H before placing fox.R (fixing "это моя же клетка"), and callFortress skips dig_down over empty ledge', () => {
  const siteSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon', 'src', 'pearls', 'foxhole', 'site.ts'), 'utf8')
  const netherSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon', 'campaign', 'stages', 'nether.ts'), 'utf8')

  assert.match(siteSrc, /if \(!bot\.entity\.position\.floored\(\)\.equals\(fox\.H\)\) await foxDropIn\(bot, fox\)/)
  assert.match(siteSrc, /\/моя же клетка\/\.test\(String\(r\.reason \|\| ''\)\)\) await foxDropIn\(bot, fox\)/)
  assert.match(netherSrc, /const emptyUnder = \/под ногами пустота\//)
  assert.match(netherSrc, /if \(!emptyUnder && y\(\) > y0 - 2\)/)
})

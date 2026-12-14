'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { REPO_ROOT } from '../src/paths'

test('W42-1: pearls/seek pickTrader uses hoglin radius 12 (allowing barter in hoglin_stable) while keeping piglin_brute radius 20, and seek caps digging/blind hops', () => {
  const { pickTrader } = require('../src/pearls/seek')
  const piglin = { id: 1, name: 'piglin', baby: false, angry: false, dist: 6, pos: { x: 0, y: 50, z: 0 } }
  const hoglinFar = { id: 2, name: 'hoglin', pos: { x: 15, y: 50, z: 0 }, dist: 15 }
  const hoglinClose = { id: 3, name: 'hoglin', pos: { x: 10, y: 50, z: 0 }, dist: 10 }
  const bruteMid = { id: 4, name: 'piglin_brute', pos: { x: 15, y: 50, z: 0 }, dist: 15 }

  assert.equal(pickTrader([piglin], [hoglinFar])?.id, 1, 'hoglin at 15 bl. (>12) must NOT block trading with a visible piglin in hoglin_stable')
  assert.equal(pickTrader([piglin], [hoglinClose]), null, 'hoglin at 10 bl. (<12) must still block trading')
  assert.equal(pickTrader([piglin], [bruteMid]), null, 'piglin_brute at 15 bl. (<20) must still block trading')

  const seekSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/pearls/seek.ts'), 'utf8')
  assert.match(seekSrc, /const foeRadius = \(f: \{ name\?: string \}\) => f\?\.name === 'piglin_brute' \? FOE_R : 12/)
  assert.match(seekSrc, /seekBores < 2 && pickSwingsLeft\(bot\) > 12/)
  assert.match(seekSrc, /if \(!to \|\| \+\+blind > (?:6|blindLimit)\)/)
})

test('W42-2: bastion/run-setup barterOnly skips prepareBarterCover without any pickaxe and widens open barter fallback (hp>=14, radius 24)', () => {
  const setupSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/run-setup.ts'), 'utf8')
  assert.match(setupSrc, /const hasAnyPick = typeof bot\.inventory\?\.items !== 'function' \|\| \(bot\.inventory\.items\(\) \|\| \[\]\)\.some\(\(i: any\) => \/_pickaxe\$\/\.test\(i\.name\)\)/)
  assert.match(setupSrc, /const restored = near && hasAnyPick && await prepareBarterCover/)
  assert.match(setupSrc, /\(bot\.health \?\? 0\) >= 14 &&\s*mobs\(bot, 'piglin', 24\)\.some\(e => !isBaby\(bot, e\)\)/)
})

test('W42-3: blaze-melee adds emergency survival bail without FR at critical HP (<=4.5 or <=6.5 when pit+box unavailable) and guards bridge-edge retreat step', () => {
  const meleeSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/blaze-melee.ts'), 'utf8')
  assert.match(meleeSrc, /if \(!fr\(\) && \(hp <= 4\.5 \|\| \(hp <= 6\.5 && \(badPitNear \|\| now < \(out\.pitOffUntil \|\| 0\)\) && now < \(out\.boxOffUntil \|\| 0\)\)\)\)/)
  assert.match(meleeSrc, /out\.bail = true/)
  assert.match(meleeSrc, /const awayHasFloor = \[1, 2\]\.some\(d =>/)
  assert.match(meleeSrc, /if \(awayHasFloor\) \{/)
})

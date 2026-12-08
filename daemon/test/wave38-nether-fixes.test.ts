'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { REPO_ROOT } from '../src/paths'

test('W38-1: sealed-gold/route.ts marks foreign-air cells ("вскрою чужой воздух X,Y,Z") into S.badFloors so A* routes around them to gold', () => {
  const src = fs.readFileSync(path.join(REPO_ROOT, 'daemon', 'src', 'bastion', 'sealed-gold', 'route.ts'), 'utf8')
  assert.match(src, /const foreignAirCell = \/\^\(\?:вскрою \)\?чужой воздух/)
  assert.match(src, /;\(S\.badFloors \|\|= new Set\(\)\)\.add\(foreignAirCell\[1\]\)/)
  // Verify the regex extracts the exact cell from all 4 w37-l25-ne-run/slot-4 stop reasons
  const re = /^(?:вскрою )?чужой воздух (-?\d+,-?\d+,-?\d+)/
  assert.equal(re.exec('вскрою чужой воздух 46,48,35')?.[1], '46,48,35')
  assert.equal(re.exec('вскрою чужой воздух 31,43,26')?.[1], '31,43,26')
  assert.equal(re.exec('чужой воздух 50,36,33')?.[1], '50,36,33')
  // Preserve W8-1b and W29-1b contracts
  assert.match(src, /maxNodes: inTunnel \? 4000 : 8000, maxMs: 250/)
  assert.match(src, /const skipTargets = openingTargets\?\.length && openingTargets\.length < tk\.tg\.length \? openingTargets : tk\.tg\.map\(t => t\.k\)/)
})

test('W38-2: stages/nether.ts defers bastion mining on missing iron_pickaxe when fortress is already known so GetBlazeRods runs', () => {
  const src = fs.readFileSync(path.join(REPO_ROOT, 'daemon', 'campaign', 'stages', 'nether.ts'), 'utf8')
  assert.match(src, /if \(d\.need && d\.need\.what === 'iron_pickaxe'\) \{[\s\S]*?if \(known\.fortress && rodsWanted\(\)\) \{\s*deferBastionMining\(b\)/)
  // Preserve W19-1c and W24-1b literals
  assert.match(src, /const tacShort = \(f\.status === 'interrupted' \|\| f\.code === 'TACTICAL'\) && \(Number\(fd\.seconds\) \|\| 0\) < 25/)
  assert.match(src, /const tunnelProgress = got \|\| \(hasPredGold && \(approached \|\| dugInTunnel >= 6 \|\| movedInBastion >= 3\)\)/)
})

test('W38-3: bastion seals/pillars against magma_cube and fortress/legs treats heard piglin_brute & close magma_cube as covered-leg threats', () => {
  const towerSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon', 'src', 'bastion', 'tower-scan.ts'), 'utf8')
  const defSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon', 'src', 'bastion', 'defense.ts'), 'utf8')
  const legsSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon', 'src', 'fortress', 'legs.ts'), 'utf8')

  assert.match(towerSrc, /const FOES_RE = \/\^\(piglin_brute\|hoglin\|zoglin\|magma_cube\)\$\//)
  assert.match(defSrc, /piglin_brute\|piglin\|hoglin\|zoglin\|skeleton\|magma_cube/)
  assert.match(defSrc, /if \(a\.name === 'magma_cube' && \(\(bot\.health \?\? 20\) <= 14 \|\| mobs\(bot, 'magma_cube', 8\)\.length >= 2\)\)/)
  assert.match(legsSrc, /match: \/piglin_brute\//)
  assert.match(legsSrc, /e\.name === 'magma_cube' && \(e\.dist \?\? 99\) <= 16/)
})

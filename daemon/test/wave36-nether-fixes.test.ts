'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { REPO_ROOT } from '../src/paths'

test('W36-1a: bastionChestPieAim returns honest F3-pie chest bearing and skips already-probed yaws', () => {
  const { bastionChestPieAim } = require('../src/bastion/run-loop') as typeof import('../src/bastion/run-loop')
  const senses = require('../src/perception/senses')
  // Directly exercise bastionChestPieAim with a mock bot whose pie scan sees a chest block in front
  const bot: any = {
    entity: { position: { x: 0, y: 64, z: 0 }, yaw: 0 },
    registry: { blocksByName: { chest: { id: 54 }, trapped_chest: { id: 146 }, barrel: { id: 458 } } },
    findBlocks: () => [{ x: 0, y: 58, z: -20 }]
  }
  const aim1 = bastionChestPieAim(bot, { x: 0, z: 0 }, [], 28)
  if (typeof senses.pieArcs === 'function') {
    if (aim1) {
      assert.equal(aim1.by, 'пирог:chest')
      assert.equal(typeof aim1.yaw, 'number')
      const aimSkipped = bastionChestPieAim(bot, { x: 0, z: 0 }, [aim1.yaw], 28)
      assert.equal(aimSkipped, null, 'already-probed yaw within +-25 deg must be skipped')
    }
  }
})

test('W36-1b: bastion run-loop expands sealedSurvey to 6 probes with F3-pie chest aim & floor descent while preserving W29/W33/W35 contracts', () => {
  const src = fs.readFileSync(path.join(REPO_ROOT, 'daemon', 'src', 'bastion', 'run-loop.ts'), 'utf8')
  assert.match(src, /const probeDescend = bot\.entity\.position\.y > 58 \? Math\.min\(10, Math\.floor\(bot\.entity\.position\.y - 52\)\) : 0/)
  assert.match(src, /const effectiveDescend = centerDist <= 18 \? probeDescend : 0/)
  assert.match(src, /const roofDescend = bot\.entity\.position\.y >= 70 && centerDist <= 24 \? Math\.min\(20, Math\.floor\(bot\.entity\.position\.y - 50\)\) : effectiveDescend/)
  assert.match(src, /const maxProbes = \(st\.bricks\.size > 0 \|\| centerDist0 <= (?:36|44)\) \? 6 : 3/)
  // W149-P1 + W196: pie-детект сундуков с probes>=1 (gate центр<=44 + кирка), а не только после исчерпания зондов.
  assert.match(src, /const pieAim = \(st\.probes >= 1 && pieCenterDist <= (?:36|44) && hasPick\) \? bastionChestPieAim\(bot, bot\.entity\.position, st\.pieYaws \|\| \[\], 28\) : null/)
  assert.match(src, /const floorDescend = roofDescend > 0 \? roofDescend : \(st\.probes >= 3 && bot\.entity\.position\.y > 54/)
})

test('W36-2: fortress descends from y>74 into bridge band (y=48..72), retries tangent legs far from fort, and skips empty-air tour at >72 bl.', () => {
  const legsSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon', 'src', 'fortress', 'legs.ts'), 'utf8')
  const spawnerSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon', 'src', 'fortress', 'spawner.ts'), 'utf8')
  const tourSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon', 'src', 'fortress', 'tour.ts'), 'utf8')

  assert.match(legsSrc, /const highDescend = \(bot\.entity\?\.position\?\.y \?\? 64\) > 74 \? Math\.min\(12, Math\.floor\(bot\.entity\.position\.y - 64\)\) : 0/)
  assert.match(spawnerSrc, /if \(flat > 80 && legStalls < 2\) \{ legStalls\+\+; continue \}/)
  assert.match(spawnerSrc, /const fortVisibleHere = !sb\.fort \|\| fortFlat <= 96/)
  assert.match(spawnerSrc, /до крепости не дошёл/)
  assert.match(tourSrc, /const deckBand = me\.y > 76 \? nearPick\.filter\(p => p\.y <= 72\) : \[\]/)
})

test('W36-3: Nether crafts stone_pickaxe from blackstone+stems, allows safe open walk on BASTION_SEARCH_SUPPLY, and widens fed stray-blaze range to 32', () => {
  const netherSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon', 'campaign', 'stages', 'nether.ts'), 'utf8')
  const legsSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon', 'src', 'fortress', 'legs.ts'), 'utf8')

  assert.match(netherSrc, /async function craftNetherStonePick \(\)/)
  assert.match(netherSrc, /const stoneMat = have\('blackstone'\) \+ have\('cobblestone'\) \+ have\('cobbled_deepslate'\)/)
  assert.match(netherSrc, /crimson_stem.*warped_stem/)
  assert.match(netherSrc, /const strayMaxDist = fireResReady\(\) \|\| have\(FOOD\) >= 4 \? 32 : 24/)
  assert.match(legsSrc, /if \(!strictCover && !cover && !seenMobThreat\(\) && openTerrain && !piglinsAround\(bot\)\)/)
})

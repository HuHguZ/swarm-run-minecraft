'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { REPO_ROOT } from '../src/paths'

test('W43-1: bastion sealedSurvey caps probe length (16/12) and total blind survey digs (<=90), and sgChest/sgTake re-seal exposed openings against angry piglins', () => {
  const loopSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/run-loop.ts'), 'utf8')
  assert.match(loopSrc, /if \(\(st\.surveyDug \|\| 0\) >= 90 && TN\.lowUses\(bot\) < 40 && !st\.gold\.size && !st\.pred\.size\)/)
  assert.match(loopSrc, /const cappedProbeSteps = (?:pieAim \? Math\.min\(24, probeSteps\) : )?Math\.min\(probeSteps, st\.probes <= 1 \? 16 : 12\)/)
  assert.match(loopSrc, /st\.surveyDug = \(st\.surveyDug \|\| 0\) \+ \(r\?\.dug \|\| 0\)/)
  // Preserve W33-1b & W36-1b contracts
  assert.match(loopSrc, /const probeSteps = Math\.min\(36, Math\.max\(st\.probes <= 1 \? 22 : 16, Math\.ceil\(centerDist\) \+ 10\)\)/)
  assert.match(loopSrc, /const maxProbes = \(st\.bricks\.size > 0 \|\| centerDist0 <= (?:36|44)\) \? 6 : 3/)

  const goldSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/sealed-gold/gold.ts'), 'utf8')
  assert.match(goldSrc, /if \(typeof sealBody === 'function' && sg\.S && sg\.SL && !ctl\.aborted && sg\.SL\.exposure\(sg\.bot, sg\.S\.own\)\.length\)/)
  assert.match(goldSrc, /if \(S\.exposed && !ctl\.aborted && typeof sealBody === 'function'\)/)
})

test('W43-2: fortress/sweep breakoutFromEnclosed descends from y>58 to y<=52 and bores up to 28 steps to break out of netherrack mountains', () => {
  const sweepSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/fortress/sweep.ts'), 'utf8')
  assert.match(sweepSrc, /if \(bot\.entity\.position\.y > 58\)/)
  assert.match(sweepSrc, /if \(bot\.entity\.position\.y <= 52\) break/)
  assert.match(sweepSrc, /maxSteps: 28, minY/)
})

test('W43-3: stages/nether.ts sidesteps nether_portal in bore face and defers bastion to known fortress on supplyNeeded (VM-safe guards)', () => {
  const netherSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/campaign/stages/nether.ts'), 'utf8')
  assert.match(netherSrc, /if \(!died && dim\(\) === 'the_nether' && state\.pos && \/nether_portal в забое\/\.test\(ntWhy\)\)/)
  assert.match(netherSrc, /if \(ns\.pickSwings < 260 && !canCraftNetherPick && typeof known === 'object' && known\?\.fortress &&[\s\S]*?deferBastionMining\(b\)\s*return/)
})

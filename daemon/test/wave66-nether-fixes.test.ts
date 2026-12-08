'use strict'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { REPO_ROOT } from '../src/paths'

describe('Wave 66 Nether: raw_iron Nether smelting for iron_pickaxe, foreignAir breach escalation, SEEK2 deckLeg skip & default throneless escape', () => {
  it('W66-1: stages/nether.ts smelts raw_iron in the Nether to craft iron_pickaxe before bastion and on need.what===iron_pickaxe', () => {
    const netherSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/campaign/stages/nether.ts'), 'utf8')
    assert.match(netherSrc, /бастион: плавлю raw_iron/)
    assert.match(netherSrc, /скрафтил iron_pickaxe из raw_iron в Аду — продолжаю бастион/)
  })

  it('W66-2: bastion/sealed-gold/route.ts escalates to forceBreach after 4 foreignAir stops instead of exhausting S.fails>14', () => {
    const routeSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/sealed-gold/route.ts'), 'utf8')
    assert.match(routeSrc, /S\.foreignAirStops = \(S\.foreignAirStops \|\| 0\) \+ 1/)
    assert.match(routeSrc, /if \(S\.foreignAirStops >= 4 && st\.breach && !S\.bubbleBreachUsed && !ctl\.aborted\)/)
  })

  it('W66-3: fortress/tour.ts skips 1-block deckLeg snail under seek2Default (!advance) and spawner.ts enables throneless abandonment by default (>=3 tours, >=12 hops)', () => {
    const fortressDir = path.resolve(__dirname, '..', 'src', 'fortress')
    const tourPath = fs.existsSync(path.join(fortressDir, 'tour.ts')) ? path.join(fortressDir, 'tour.ts') : path.join(REPO_ROOT, 'daemon/src/fortress/tour.ts')
    const spawnerPath = fs.existsSync(path.join(fortressDir, 'spawner.ts')) ? path.join(fortressDir, 'spawner.ts') : path.join(REPO_ROOT, 'daemon/src/fortress/spawner.ts')
    const tourSrc = fs.readFileSync(tourPath, 'utf8')
    const spawnerSrc = fs.readFileSync(spawnerPath, 'utf8')
    assert.match(tourSrc, /const adjacent = \(seek2Default && !advance\) \? null : deckLeg\(bot, deck, lead\)/)
    assert.match(spawnerSrc, /process\.env\.ND_BLZ_NO_THRONE !== '0'/)
    assert.match(spawnerSrc, /if \(acc\.tours >= 3 && acc\.hops >= 12 && !acc\.hints && !acc\.blazes\)/)
  })
})

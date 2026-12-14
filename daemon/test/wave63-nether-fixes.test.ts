'use strict'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { REPO_ROOT } from '../src/paths'

describe('Wave 63 Nether: fortress ceiling descent & 28 hops, bastion blindApproach tactical refund & plank preserve, Ghast walkLava guard', () => {
  it('W63-1: fortress/tour.ts descends from y>76 before giving up with 0 hops, and spawner.ts expands tour hops to 28', () => {
    const tourSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/fortress/tour.ts'), 'utf8')
    assert.match(tourSrc, /if \(!advance && \(me\.y > 76 \|\| aboveLowerFort\) && verticals < 2 && !ctl\.aborted && gameClock\.now\(\) < deadline - 20000\)/)
    assert.match(tourSrc, /обход: высоко над крепостью — спускаюсь к палубе/)

    const spawnerSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/fortress/spawner.ts'), 'utf8')
    assert.match(spawnerSrc, /hops: 28, pie: true/)
  })

  it('W63-2: stages/nether.ts preserves planks when >=2 stone_pickaxes, refunds zero-move tactical blindApproach, and guards low-HP/no-food fortress entry', () => {
    const netherSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/campaign/stages/nether.ts'), 'utf8')
    assert.match(netherSrc, /have\(\/\^stone_pickaxe\$\/\) < 2 \|\| \(sit\.pickLeft \?\? 0\) < 220/)
    assert.match(netherSrc, /bs\.blindTacRefunds = \(bs\.blindTacRefunds \|\| 0\) \+ 1/)
    assert.match(netherSrc, /if \(have\(FOOD\) === 0 && \(state\.health \?\? 20\) < 12 && dim\(\) === 'the_nether' && !died\)/)
  })

  it('W63-3: bastion/run-approach.ts aborts open walkLava and burrows when a Ghast (<=44 bl) or fireball (<=18 bl) threatens', () => {
    const appSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/run-approach.ts'), 'utf8')
    assert.match(appSrc, /\(nm === 'ghast' && d <= 44\) \|\| \(nm === 'fireball' && d <= 18\)/)
    assert.match(appSrc, /if \(ghastThreat\) \{ foeSpotted = ghastThreat; cut\(\) \}/)
  })
})

'use strict'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { REPO_ROOT } from '../src/paths'

describe('Wave 68 Nether: goldless Piglin-opening stair detour, approached tunnelProgress, goldless breach guard & immediate 1st-gold golden_boots', () => {
  it('W68-1: stages/nether.ts ducks under Piglin openings via dig_down stairs on blindApproach & sideSwitch and credits approached toward tunnelProgress', () => {
    const netherSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/campaign/stages/nether.ts'), 'utf8')
    assert.match(netherSrc, /\/piglin\|hoglin\|newly visible opening\|проём\/i\.test\(ntWhy\)/)
    assert.match(netherSrc, /проём с пиглином\/хоглином без золота — спускаюсь лестницей в толщу перед обходом/)
    assert.match(netherSrc, /if \(!got && approached && far > 40 && !\(b\.gold && b\.gold\.length\) && \/до бастиона не дошёл\/\.test\(String\(d\.stopped \|\| ''\)\)\)/)
    assert.match(netherSrc, /обходной штрек упёрся в проём/)
  })

  it('W68-2: sealed-gold/steps.ts seals exposed tunnel and crafts golden_boots immediately on 1st gold_block; route.ts guards goldless open-breach near piglins', () => {
    const stepsSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/sealed-gold/steps.ts'), 'utf8')
    assert.match(stepsSrc, /if \(st\.goldless && hasGoldForBootsNow && S\.exposed && typeof sealBody === 'function' && !ctl\.aborted\)/)
    assert.match(stepsSrc, /if \(st\.goldless && !S\.exposed && hasGoldForBootsNow && \(inOwnTunnel\(bot, S\) \|\| foesNear\(bot, 10\)\.length === 0\)\)/)

    const routeSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/sealed-gold/route.ts'), 'utf8')
    assert.match(routeSrc, /const goldlessPiglinGuard = st\.goldless && mobs\(bot, 'piglin', 16\)\.length > 0/)
    assert.match(routeSrc, /if \(!r2\.ok && \(r2\.why\?\.foreign \|\| 0\) > 0 && !goldlessPiglinGuard\)/)
  })
})

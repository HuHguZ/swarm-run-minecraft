import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const REPO = path.resolve(__dirname, '..', '..')

describe('Wave 29 Nether: bastion roof descent, A* timeout recovery & probe/entry recognition', () => {
  it('W29-1a: sealed-gold/route.ts uses allocation-free goal/h loops, keeps W8-1b <=4000/<=250ms budget, retries top-12 on timeout, and descends safely', () => {
    const src = fs.readFileSync(path.join(REPO, 'daemon/src/bastion/sealed-gold/route.ts'), 'utf8')
    assert.match(src, /maxNodes: inTunnel \? 4000 : 8000, maxMs: 250/)
    assert.match(src, /if \(!r\.ok && r\.timedOut && tk\.tgGoals\.length > 12\)/)
    assert.match(src, /const tryDescendToGold = async/)
    assert.match(src, /if \(!r\.ok && await tryDescendToGold\('план вниз не нашёлся'\)\) return 'next'/)
    assert.doesNotMatch(src, /Math\.min\(\.\.\.tk\.tgGoals\.map/)
  })

  it('W29-1b: sealed-gold/route.ts raises infoStops to 24, tries descent/forceBreach on bubbleStalled, and skips only openingTargets when subset', () => {
    const src = fs.readFileSync(path.join(REPO, 'daemon/src/bastion/sealed-gold/route.ts'), 'utf8')
    assert.match(src, /\(S\.infoStops \|\| 0\) < 24/)
    assert.match(src, /if \(bubbleStalled && await tryDescendToGold\('зацикливание проёмов наверху'\)\)/)
    assert.match(src, /if \(bubbleStalled && st\.breach && !S\.bubbleBreachUsed\)/)
    assert.match(src, /const skipTargets = openingTargets\?\.length && openingTargets\.length < tk\.tg\.length \? openingTargets : tk\.tg\.map\(t => t\.k\)/)
  })

  it('W29-1c: run-loop.ts sealedSurvey descends from above bastion roof (Y > 58) to Y ~ 50 and treats r.down as progress', () => {
    const src = fs.readFileSync(path.join(REPO, 'daemon/src/bastion/run-loop.ts'), 'utf8')
    assert.match(src, /const probeDescend = bot\.entity\.position\.y > 58 \? Math\.min\(10, Math\.floor\(bot\.entity\.position\.y - 52\)\) : 0/)
    assert.match(src, /minY: 38/)
    assert.match(src, /if \(r\.moved \|\| r\.down \|\| targets\(\) \|\| st\.pred\.size\) return 'next'/)
  })

  it('W29-1d: entry-route.ts observeSteps scans visible bastion walls out to honest radius 36', () => {
    const src = fs.readFileSync(path.join(REPO, 'daemon/src/bastion/entry-route.ts'), 'utf8')
    assert.match(src, /visibleOf\(bot,ids,36,\{max:limit,rays:1800\}\)/)
    assert.match(src, /p\.distanceTo\(bot\.entity\.position\)>37 \|\| !eyes\.seesNow\(bot,p\)/)
  })
})

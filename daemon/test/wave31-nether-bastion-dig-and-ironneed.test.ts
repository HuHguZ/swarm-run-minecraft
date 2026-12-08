'use strict'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { REPO_ROOT } from '../src/paths'

const Vec3: typeof import('vec3').Vec3 = require('vec3')

describe('Wave 31 Nether: bastion dig timeout bypass, BASTION_SEARCH_SUPPLY unmasking & chestsOnly ironNeed', () => {
  it('W31-1a: sealed.digCell returns no-pick:<block> immediately on BASTION_SEARCH_SUPPLY instead of masking as server timeout', async () => {
    const SL: typeof import('../src/sealed') = require('../src/sealed')
    const block = {
      name: 'blackstone',
      position: new Vec3(44, 70, 26),
      boundingBox: 'block',
      diggable: true,
      hardness: 1.5,
      material: 'mineable/pickaxe',
      canHarvest: () => true,
      digTime: () => 400
    }
    const bot: any = {
      version: '1.21.11',
      _client: { on: () => {}, removeListener: () => {} },
      on: () => {},
      removeListener: () => {},
      entity: { position: new Vec3(44.5, 70, 25.5), onGround: true, effects: {} },
      heldItem: { name: 'stone_pickaxe', type: 1 },
      inventory: { items: () => [{ name: 'stone_pickaxe', type: 1 }] },
      blockAt: () => block,
      digTime: () => 400,
      lookAt: async () => {},
      stopDigging: () => {},
      dig: async () => { throw new Error('BASTION_SEARCH_SUPPLY: no expendable tool for visible blackstone') }
    }
    const res = await SL.digCell(bot, new Vec3(44, 70, 26), { interrupted: () => false })
    assert.equal(res, 'no-pick:blackstone')
  })

  it('W31-1b: sealed-gold/route.ts blacklists cells in S.badDigs after 2 dig failures so A* routes around stuck blocks', () => {
    const routeSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/sealed-gold/route.ts'), 'utf8')
    assert.match(routeSrc, /if \(S\.badDigs\?\.has\(k\)\) return SL\.HARD/)
    assert.ok(routeSrc.includes("const digFail = /^копка (-?\\d+,-?\\d+,-?\\d+):\\s*(.+)/.exec(ex.why || '')"))
    assert.match(routeSrc, /\(S\.badDigs \|\|= new Set\(\)\)\.add\(dk\)/)
  })

  it('W31-1c: bastion/run-loop.ts sets st.ironNeed=true on chestsOnly probe exhaustion without false notRecognized when gold is predicted', () => {
    const loopSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/run-loop.ts'), 'utf8')
    assert.match(loopSrc, /if \(st\.chestsOnly\) \{\s*st\.ironNeed = true\s*if \(!st\.pred\.size && !st\.gold\.size\) st\.notRecognized = true\s*return 'stop'\s*\}/)
  })

  it('W31-1d: bastion/sealed-gold/steps.ts crafts emergency wooden_pickaxe inside bastion when stone picks run out with planks', () => {
    const stepsSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/sealed-gold/steps.ts'), 'utf8')
    assert.match(stepsSrc, /actions\.craft\(session, ctl, \{ item: 'wooden_pickaxe', count: 1 \}\)/)
  })
})

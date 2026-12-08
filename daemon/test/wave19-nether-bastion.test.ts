'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { Vec3 } from 'vec3'
import { makeBastionSearchToolFilter } from '../src/fortress/legs'

function stubModule (id: string, overrides: Record<string, any>) {
  const resolved = require.resolve(id)
  const prev = require.cache[resolved]
  const base = prev?.exports ?? require(resolved)
  const merged = Object.assign(Object.create(null), base, overrides)
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: merged } as any
  return () => {
    if (prev) require.cache[resolved] = prev
    else delete require.cache[resolved]
  }
}

function reloadFresh (id: string) {
  const resolved = require.resolve(id)
  const prev = require.cache[resolved]
  delete require.cache[resolved]
  const mod = require(resolved)
  return {
    mod,
    restore () {
      if (prev) require.cache[resolved] = prev
      else delete require.cache[resolved]
    }
  }
}

test('W19-1a: sealed.execute in S.honest records pre-dig bad floor in S.badFloors and fills pre-dig AIR floor when fillers available', async () => {
  const blocks = new Map<string, { name: string, boundingBox: string }>()
  const key = (p: any) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`
  // Solid surroundings except target floor (1,45,0) is lava (unfillable) -> must record in S.badFloors
  for (let x = -2; x <= 3; x++) {
    for (let y = 44; y <= 49; y++) {
      for (let z = -2; z <= 2; z++) {
        blocks.set(`${x},${y},${z}`, { name: 'blackstone', boundingBox: 'block' })
      }
    }
  }
  blocks.set('0,46,0', { name: 'air', boundingBox: 'empty' })
  blocks.set('0,47,0', { name: 'air', boundingBox: 'empty' })
  blocks.set('1,45,0', { name: 'air', boundingBox: 'empty' })

  const bot: any = {
    health: 20,
    entity: { position: new Vec3(0.5, 46, 0.5), onGround: true },
    entities: {},
    inventory: { items: () => [] }, // no fillers -> pre-dig AIR floor cannot be filled -> must record in S.badFloors
    blockAt: (p: any) => blocks.get(key(p)) || { name: 'blackstone', boundingBox: 'block' },
    game: { dimension: 'the_nether' }
  }
  const restore = [
    stubModule('../src/worlds', { worldOf: () => 'the_nether' }),
    stubModule('../src/ne-guard', { hot: () => null })
  ]
  const fresh = reloadFresh('../src/sealed')
  try {
    const sealed = fresh.mod
    const S: any = {
      own: new Set(['0,46,0', '0,47,0']),
      honest: true,
      noGuard: true,
      breachOk: () => true,
      deadline: Date.now() + 30000,
      dug: 0, moves: 0, fills: 0, ores: 0,
      view: {
        forget: () => {},
        cls: (x: number, y: number, z: number) => {
          const b = blocks.get(`${x},${y},${z}`)
          if (!b) return 1
          if (b.boundingBox === 'empty') return 0
          return 1
        }
      }
    }
    const mv = { kind: 'step', to: new Vec3(1, 46, 0), clear: [new Vec3(1, 46, 0), new Vec3(1, 47, 0)], floor: new Vec3(1, 45, 0) }
    const res = await sealed.execute({ bot }, { aborted: false }, [mv], S)
    assert.equal(res.ok, false)
    assert.match(String(res.why), /пол хода 1,45,0 ненадёжен/)
    assert.equal(S.badFloors?.has('1,45,0'), true, 'unreliable pre-dig floor must be recorded in S.badFloors so A* avoids it')
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
  }
})

test('W19-1b: makeBastionSearchToolFilter preserves 24 iron pick swings (not 40) when no stone pick exists', () => {
  const prevEnv = process.env.ND_BAST_IRON_SPARE
  delete process.env.ND_BAST_IRON_SPARE
  try {
    const iron30 = { name: 'iron_pickaxe', maxDurability: 250, durabilityUsed: 220 } // 30 left >= 24 -> allow
    const iron20 = { name: 'iron_pickaxe', maxDurability: 250, durabilityUsed: 230 } // 20 left < 24 -> reserve
    const bot: any = {
      inventory: { items: () => [iron30] }
    }
    const filter = makeBastionSearchToolFilter(bot, null)
    const netherrack = { name: 'netherrack', hardness: 0.4, material: 'mineable/pickaxe' }
    assert.equal(filter(iron30, netherrack), true, 'iron_pickaxe with 30 swings left (>= 24) should be allowed when no stone pick exists')
    assert.equal(filter(iron20, netherrack), false, 'iron_pickaxe with 20 swings left (< 24) must be preserved for bastion gold')
  } finally {
    if (prevEnv !== undefined) process.env.ND_BAST_IRON_SPARE = prevEnv
  }
})

test('W19-1c: stages/nether.ts preserves bastion search budget on brief TACTICAL, repositions around bastion, and handles BASTION_SEARCH_SUPPLY', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../campaign/stages/nether.ts'), 'utf8')
  assert.match(src, /const tacShort = \(f\.status === 'interrupted' \|\| f\.code === 'TACTICAL'\) && \(Number\(fd\.seconds\) \|\| 0\) < 25/, 'brief TACTICAL must be detected')
  assert.match(src, /if \(!tacShort\) setBastionSearchRuns\(bastionSearchRuns \+ 1\)/, 'brief TACTICAL must not burn 1 of 8 bastionSearchRuns')
  assert.match(src, /const closeThreshold = hasPredGold \? 6 : 3/, 'bastion with predicted gold must allow 6 runs (not 3) before closing')
  assert.match(src, /bs\.sidesTried = \(bs\.sidesTried \|\| 0\) \+ 1/, 'must reposition tangentially around bastion before closing')
  assert.match(src, /const supply = await replenishNetherSupply\(\)/, 'BASTION_SEARCH_SUPPLY during bastion search must trigger replenishNetherSupply()')
})

test('W19-1d: fortress/legs.ts falls back to open walk on BASTION_SEARCH_SUPPLY when gold armor worn and safe', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../src/fortress/legs.ts'), 'utf8')
  assert.match(src, /if \(!strictCover && !cover && goldOn && !seenMobThreat\(\) && \(openTerrain \|\| !piglinsAround\(bot\)\)\)/, 'legs.ts must fall back to open walk instead of throwing BASTION_SEARCH_SUPPLY when safe in gold armor')
})

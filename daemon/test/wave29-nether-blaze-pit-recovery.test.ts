import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const Vec3 = require('vec3')
const REPO = path.resolve(__dirname, '..', '..')

function stubModule (rel: string, exportsObj: Record<string, any>) {
  const id = require.resolve(rel)
  const prev = require.cache[id]
  require.cache[id] = { id, filename: id, loaded: true, exports: exportsObj } as any
  return () => { if (prev) require.cache[id] = prev; else delete require.cache[id] }
}

function reloadFresh (rel: string) {
  const id = require.resolve(rel)
  const prev = require.cache[id]
  delete require.cache[id]
  const mod = require(id)
  return { mod, restore: () => { if (prev) require.cache[id] = prev; else delete require.cache[id] } }
}

describe('Wave 29 Nether: blaze pit recovery (pitsOk > 0) and reflex dodge integrity', () => {
  it('W29-2a: digInNear at hp=13 without FR searches full r=4 and walks to a solid pillar 4 blocks away (restoring W26 pit success)', async () => {
    let walkedTo: any = null
    const bot: any = {
      health: 13,
      effects: {},
      entity: { position: new Vec3(0.5, 71, 0.5), onGround: true },
      entities: {},
      blockAt: (p: any) => {
        const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z)
        // Thin 1-block platform around (0,71,0), solid 4-deep pillar at x=3..5 (3-4 blocks away)
        if (x >= 3 && x <= 5 && z >= -1 && z <= 1 && y <= 70 && y >= 65) return { name: 'nether_bricks', boundingBox: 'block' }
        if (y === 70 && Math.abs(x) <= 5 && Math.abs(z) <= 1) return { name: 'nether_bricks', boundingBox: 'block' }
        return { name: 'air', boundingBox: 'empty' }
      }
    }
    const restore = [
      stubModule('../src/blaze/potions', { hasEffect: () => false }),
      stubModule('../src/blaze/approach', {
        walkNear: async (_b: any, _ctl: any, c: any) => {
          walkedTo = c
          bot.entity.position = new Vec3(c.x + 0.5, c.y, c.z + 0.5)
          return { ok: true }
        }
      }),
      stubModule('../src/sealed', {
        digCell: async (_b: any, c: any) => {
          bot.entity.position = new Vec3(c.x + 0.5, c.y, c.z + 0.5)
          return 'ok'
        },
        fillCell: async () => true
      })
    ]
    const fresh = reloadFresh('../src/blaze/post')
    try {
      const res = await fresh.mod.digInNear(bot, { aborted: false }, 4, { skipScreen: true })
      assert.equal(res.ok, true, `expected pit ok at hp=13 on pillar in r=4, got ${JSON.stringify(res)}`)
      assert.ok(walkedTo && walkedTo.x >= 3, 'should walk to solid pillar at distance 3..4')
    } finally {
      fresh.restore()
      for (const fn of restore) fn()
    }
  })

  it('W29-2b: digInPlace at hp=13 tolerates one 5-dmg hit (13 -> 8) without aborting an almost-finished pit', async () => {
    const solidBlock = { name: 'nether_bricks', boundingBox: 'block' }
    const bot: any = {
      health: 13,
      effects: {},
      entity: { position: new Vec3(0.5, 70, 0.5), onGround: true },
      blockAt: () => solidBlock
    }
    let digs = 0
    const restore = [
      stubModule('../src/blaze/potions', { hasEffect: () => false }),
      stubModule('../src/sealed', {
        digCell: async (_b: any, c: any, opts?: any) => {
          digs++
          if (digs === 1) bot.health = 8
          if (opts?.interrupted?.()) return 'interrupted'
          bot.entity.position = new Vec3(c.x + 0.5, c.y, c.z + 0.5)
          return 'ok'
        },
        fillCell: async () => true
      })
    ]
    const fresh = reloadFresh('../src/blaze/post')
    try {
      const res = await fresh.mod.digInPlace(bot, { aborted: false })
      assert.equal(res.ok, true, 'single 5-dmg hit from 13->8 must not abort pit digging')
      assert.equal(digs, 3)
    } finally {
      fresh.restore()
      for (const fn of restore) fn()
    }
  })

  it('W29-2c: blaze-melee never pauses reflex dodge for incoming fireball (minIncomingEta reverted) and expands closeRodRadius to 6.5 at hp>=13', () => {
    const src = fs.readFileSync(path.join(REPO, 'daemon/src/blaze-melee.ts'), 'utf8')
    assert.doesNotMatch(src, /const minIncomingEta\b/)
    assert.match(src, /if \(reflex\?\.active\(\) && \(flyingNow \? \(!reflexStuck \|\| \(!wallPending && !pitCritical\)\) : \(!wallPending && !pitUrgent\)\)\)/)
    assert.match(src, /const closeRodRadius = hp >= 13 \? 6\.5 : 4\.5/)
    assert.match(src, /phaseTo\('проход к спавнеру'\)/)
  })
})

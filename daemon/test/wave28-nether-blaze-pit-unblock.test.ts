import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const Vec3 = require('vec3')
const REPO = path.resolve(__dirname, '..', '..')

describe('Wave 28 Nether: blaze pit lowNoFr<=16, screen cell tracking & spawner unblock', () => {
  it('W28-2a: digInPlace aborts on first block at critical HP <= 4 without FR (W29 restored full r=4 pit search at hp=13)', async () => {
    const postSrc = fs.readFileSync(path.join(REPO, 'daemon/src/blaze/post.ts'), 'utf8')
    assert.match(postSrc, /if \(idx === 0 && noFr && \(bot\.health \?\? 20\) <= 4\) return \{ ok: false, why: 'урон при копке ямы' \}/)

    const { digInPlace } = require('../src/blaze/post')
    const sealed = require('../src/sealed')
    const origDig = sealed.digCell
    try {
      const solidBlock = { name: 'nether_bricks', boundingBox: 'block' }
      const bot: any = {
        health: 9,
        effects: {},
        entity: { position: new Vec3(0.5, 70, 0.5), onGround: true },
        blockAt: () => solidBlock
      }
      let digCalls = 0
      sealed.digCell = async (_b: any, _c: any, opts?: any) => {
        digCalls++
        bot.health = 4 // critical HP <= 4 while digging first block
        if (opts?.interrupted?.()) return 'interrupted'
        return 'ok'
      }
      const res = await digInPlace(bot, { aborted: false })
      assert.equal(res.ok, false)
      assert.match(String(res.why || ''), /урон при копке ямы|копка interrupted/)
      assert.equal(digCalls, 1, 'should abort after first block at critical HP <= 4')
    } finally {
      sealed.digCell = origDig
    }
  })

  it('W28-2b: placeBlazeScreen returns placedCells and invokes onPlaced callback for ownWalls tracking', async () => {
    const { placeBlazeScreen } = require('../src/blaze/wall')
    const solid = { name: 'nether_bricks', boundingBox: 'block' }
    const air = { name: 'air', boundingBox: 'empty' }
    const placed = new Set<string>()
    const bot: any = {
      entity: { position: new Vec3(0.5, 70, 0.5) },
      inventory: { items: () => [{ name: 'cobblestone', count: 16 }] },
      blockAt: (p: any) => {
        if (p.y < 70) return solid
        if (placed.has(`${p.x},${p.y},${p.z}`)) return solid
        return air
      }
    }
    const blaze = { id: 1, name: 'blaze', position: new Vec3(6.5, 70, 0.5), isValid: true }
    const tracked: string[] = []
    const res = await placeBlazeScreen(bot, { aborted: false }, [blaze], {
      maxTargets: 1,
      seesMe: () => placed.size === 0,
      blazeEye: (e: any) => e.position.offset(0, 1.4, 0),
      placeBlockAt: async (_b: any, c: any) => {
        placed.add(`${c.x},${c.y},${c.z}`)
        return { ok: true, already: false }
      },
      onPlaced: (c: any) => tracked.push(`${c.x},${c.y},${c.z}`)
    })
    assert.ok(res.placed >= 1, 'should place screen cells')
    assert.equal(res.placedCells.length, res.placed, 'placedCells should match placed count')
    assert.equal(tracked.length, res.placed, 'onPlaced should be invoked for every placed cell')
  })

  it('W28-2c: blaze-melee wires onPlaced: recordOwnWall, adds spawner breach >12s, and protects active shields', () => {
    const src = fs.readFileSync(path.join(REPO, 'daemon/src/blaze-melee.ts'), 'utf8')
    const calls = src.match(/placeBlazeScreen\(/g) || []
    const wired = src.match(/onPlaced: recordOwnWall/g) || []
    assert.ok(calls.length >= 5, `expected >=5 placeBlazeScreen calls, got ${calls.length}`)
    assert.equal(wired.length, calls.length, 'every placeBlazeScreen call in blaze-melee must record ownWalls')
    assert.match(src, /phaseTo\('проход к спавнеру'\)/)
    assert.match(src, /B\.windowForPost \? B\.windowForPost\(bot, spawner\) : null/)
    assert.match(src, /const wallClearThreshold = quietNoSight \? 1 : 16/)
    assert.match(src, /!blazes\.some\(e => B\.seesMe\(bot, e\)\) && !radar\.incoming\(now\)\.length/)
  })
})

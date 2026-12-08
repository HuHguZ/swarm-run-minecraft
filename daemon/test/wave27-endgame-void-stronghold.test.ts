'use strict'
// Wave 27 Endgame (w26-l2-sh-dragon/slot-1..4):
// 1) Outer End pillar void safety: openCage drops outward void face (-main) at r>=30 & rejects nearEdge/y<48 lips; dropSpot rejects nearEdge/y<46;
// 2) End island lower-cliff safety: dfToCenter does NOT skip at (44,44,2) (y<54 or nearEdge), endMovements excludes void & penalizes low cliff edges;
// 3) endportal/wet.ts surfaceY covers y=58..110+ so sea-level dry shores at y=63 are found (fixing "сухой земли в 112 блоках нет");
// 4) Stronghold survival: room-steps.ts eats at hp<16 & silverfish retreatAtHealth=10; stages/end.ts rotates persistent shCliffShifts with maxFallHp:0 & avoids 8x travel stall.
import test = require('node:test')
import assert = require('node:assert/strict')
import * as fs from 'node:fs'
import * as path from 'node:path'
import { Vec3 } from 'vec3'
import { openCage } from '../src/dragon/pillar-run/crystals'
import { dropSpot } from '../src/dragon/station-plan'
import { surfaceY } from '../src/endportal/wet'

test('W27-1: openCage on outer pillar r=43 never picks outward void face or cliff lip, and dropSpot rejects nearEdge/low landings', async () => {
  // Outer pillar centered at (43, 75, 0) (r=42.5 from center (0.5, 0.5)), island ends at x=46 (void for x>=47!).
  // Only outward side (+X at x=46) and tangential sides (+Z/-Z near edge) exist if inward (-X at x=40) is blocked by cloud -> openCage must reject void-edge cells!
  const mkBot = (pos: Vec3, islandMaxX: number, extraBlock?: (p: Vec3) => any): any => ({
    entity: { id: 1, position: pos, onGround: true, yaw: 0, pitch: 0 },
    health: 20,
    food: 20,
    entities: {},
    inventory: { items: () => [{ name: 'iron_pickaxe', count: 1 }, { name: 'water_bucket', count: 1 }, { name: 'cobblestone', count: 64 }], slots: new Array(45).fill(null) },
    blockAt: (p: Vec3) => {
      if (extraBlock) { const eb = extraBlock(p); if (eb) return eb }
      const x = Math.floor(p.x); const y = Math.floor(p.y); const z = Math.floor(p.z)
      if (x > islandMaxX) return { name: 'air', boundingBox: 'empty', position: new Vec3(x, y, z) }
      return { name: y < 60 ? 'end_stone' : 'air', boundingBox: y < 60 ? 'block' : 'empty', position: new Vec3(x, y, z) }
    }
  })

  // dropSpot: standing at (45.5, 76, 0.5) near void at x>=47 -> dropping +X (x=46.5, 1 bl from void) MUST return null!
  const botCliff = mkBot(new Vec3(45.5, 76, 0.5), 46)
  assert.equal(dropSpot(botCliff, { x: 1, z: 0 }), null, 'dropSpot must reject landing within 2 bl of void (+X cliff lip)')
  // Dropping inward -X (x=43.5, 3 bl inside island) MUST succeed!
  const inwardSpot = dropSpot(botCliff, { x: -1, z: 0 })
  assert.ok(inwardSpot, 'dropSpot must accept safe inward landing >=3 bl from void')
  assert.equal(Math.floor(inwardSpot.x), 44)

  // dropSpot: landing at y=44 (< 46 bottom-of-island overhang) MUST return null!
  const botLow = mkBot(new Vec3(40.5, 70, 0.5), 60, (p: Vec3) => {
    const y = Math.floor(p.y)
    return { name: y < 44 ? 'end_stone' : 'air', boundingBox: y < 44 ? 'block' : 'empty', position: p.floored() }
  })
  assert.equal(dropSpot(botLow, { x: -1, z: 0 }), null, 'dropSpot must reject landing below y=46')

  // openCage on outer pillar (43, 75, 0) where inward & tangential sides are blocked (air/void) and ONLY outward x=46 exists:
  // must reject outward face / cliff lip instead of building tower on void edge!
  const botOuter = mkBot(new Vec3(38.5, 60, 0.5), 46, (p: Vec3) => {
    const x = Math.floor(p.x); const y = Math.floor(p.y); const z = Math.floor(p.z)
    if (x >= 41 && x <= 45 && Math.abs(z) <= 2 && y <= 75) return { name: 'obsidian', boundingBox: 'block', position: new Vec3(x, y, z) }
    // Void everywhere except the 1-block outward cliff lip at x=46
    if (x !== 46) return { name: 'air', boundingBox: 'empty', position: new Vec3(x, y, z) }
    return null
  })
  const cr = { id: 99, cx: 43, cz: 0, top: 75, bars: 0, pos: new Vec3(43.5, 76, 0.5) }
  const res = await openCage({ bot: botOuter }, { aborted: false, onAbort: [] }, cr, {}, { dodges: {} }, { melee: true })
  assert.equal(res.ok, false)
  assert.match(res.why, /под столб нет места/)
})

test('W27-2: route.ts, bridge-to-island.ts, crystals.ts, and walk.ts guard against y<54 / nearEdge void cliffs', () => {
  const routeSrc = fs.readFileSync(path.resolve(__dirname, '../src/dragon/dragon/route.ts'), 'utf8')
  assert.match(routeSrc, /m\.y >= 54 && !nearEdge\(bot, m, 3\)/)

  const bridgeSrc = fs.readFileSync(path.resolve(__dirname, '../src/dragon/bridge-to-island.ts'), 'utf8')
  assert.match(bridgeSrc, /gyN \+ 1 >= 50 && !nearEdge\(bot, new Vec3\(nx \+ 0\.5, gyN \+ 1, nz \+ 0\.5\), 2\)/)

  const walkSrc = fs.readFileSync(path.resolve(__dirname, '../src/dragon/pillar-run/walk.ts'), 'utf8')
  assert.match(walkSrc, /voidBelow\(bot, fx, b\.position\.y, fz, 16\)/)

  const crysSrc = fs.readFileSync(path.resolve(__dirname, '../src/dragon/pillar-run/crystals.ts'), 'utf8')
  assert.match(crysSrc, /pillarR >= 30/)
  assert.match(crysSrc, /const dropDirs = \(s\.x === main\.x && s\.z === main\.z\) \? \[main\] : \[main, s\]/)
})

test('W27-3: endportal/wet.ts surfaceY finds sea-level shore at y=63 from both water (me.y=61) and underground (me.y=47)', () => {
  const prevHonest = process.env.ND_HONEST_SHAFT
  process.env.ND_HONEST_SHAFT = '0'
  try {
    const mkSurfaceBot = (groundY: number, eyeY = groundY): any => ({
      entity: { position: new Vec3(0.5, eyeY, 0.5), height: 1.8 },
      blockAt: (p: Vec3) => {
        const y = Math.floor(p.y)
        if (y < groundY) return { name: 'grass_block', boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]], position: p.floored() }
        return { name: 'air', boundingBox: 'empty', shapes: [], position: p.floored() }
      }
    })

    // Sea-level shore at y=63 (block at y=62, air at y=63)
    const botSea = mkSurfaceBot(63, 63)
    assert.equal(surfaceY(botSea, 10, 10, 61), 63, 'must find sea-level y=63 shore from me.y=61')
    assert.equal(surfaceY(botSea, 10, 10, 47), 63, 'must find sea-level y=63 shore from underground me.y=47')
    assert.equal(surfaceY(botSea, 10, 10, 110), 63, 'must find sea-level y=63 shore even when fromY=110')

    // Mountain plateau at y=117
    const botMtn = mkSurfaceBot(117, 117)
    assert.equal(surfaceY(botMtn, 10, 10, 115), 117, 'must still find mountain surface at y=117')
  } finally {
    if (prevHonest === undefined) delete process.env.ND_HONEST_SHAFT
    else process.env.ND_HONEST_SHAFT = prevHonest
  }
})

test('W27-4: room-steps.ts raises silverfish/heal safety thresholds and stages/end.ts rotates shCliffShifts & avoids 8x ocean travel stall', () => {
  const roomSrc = fs.readFileSync(path.resolve(__dirname, '../src/endportal/room-steps.ts'), 'utf8')
  assert.match(roomSrc, /\(bot\.health \?\? 20\) < 16 && \(bot\.food \?\? 20\) < 19/)
  assert.match(roomSrc, /target: 'silverfish', timeoutSeconds: 12, retreatAtHealth: 10/)
  assert.match(roomSrc, /target: 'silverfish', timeoutSeconds: 10, retreatAtHealth: 10/)

  const endSrc = fs.readFileSync(path.resolve(__dirname, '../campaign/stages/end.ts'), 'utf8')
  assert.match(endSrc, /let shCliffShifts = 0/)
  assert.match(endSrc, /const ang = \(shCliffShifts\+\+ % 4\) \* \(Math\.PI \/ 2\)/)
  assert.match(endSrc, /surface: false, timeoutSeconds: 45, maxFallHp: 0/)
  assert.match(endSrc, /if \(canLink\(\)\) \{\r?\n\s*await viaNetherTo\(P, 'к другой крепости кольца'\)/)
  assert.equal(/const progressed\s*=/.test(endSrc), false)
})

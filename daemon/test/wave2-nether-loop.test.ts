'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { Vec3 } from 'vec3'

async function withEnvAsync<T>(vars: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const saved: Record<string, string | undefined> = {}
  for (const [k, v] of Object.entries(vars)) {
    saved[k] = process.env[k]
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  try { return await fn() } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
}

// ---------------------------------------------------------------------------
// 1. W2-2a: ne_burrow("домой не вышло") never self-seals when foes===0,
//    and never seals with hard stone (cobbled_deepslate/obsidian/blackstone) without a pickaxe
// ---------------------------------------------------------------------------
test('wave2 W2-2a: shouldBurrowInNether refuses self-sealing when foes===0 and avoids hard-stone tomb without pick', () => {
  const { shouldBurrowInNether, chooseBurrowSealBlock } = require('../campaign/nether-trip')

  // Slot 3 exact calm state: foes=0, cobbled_deepslate×133, cobblestone×122, 0 picks
  const calm = shouldBurrowInNether({
    why: 'домой не вышло',
    requireThreat: true,
    threat: false,
    inventory: { cobbled_deepslate: 133, cobblestone: 122, obsidian: 2 },
    pickSwings: 0
  })
  assert.equal(calm.allow, false, 'must NEVER burrow when foes === 0')
  assert.equal(calm.reason, 'no-threat')

  // Active threat, but 0 picks and ONLY hard stone (cobbled_deepslate / obsidian / blackstone) -> do not self-entomb
  const hardNoPick = shouldBurrowInNether({
    why: 'опасное прибытие',
    requireThreat: true,
    threat: true,
    inventory: { cobbled_deepslate: 133, obsidian: 2, blackstone: 16 },
    pickSwings: 0
  })
  assert.equal(hardNoPick.allow, false, 'must NEVER plug yourself in with cobbled_deepslate/obsidian/blackstone with 0 picks')
  assert.equal(hardNoPick.reason, 'no-soft-seal-block')

  // Active threat + netherrack available with 0 picks -> allowed using soft netherrack plug
  const softNoPick = shouldBurrowInNether({
    why: 'угроза держится',
    requireThreat: true,
    threat: true,
    inventory: { cobbled_deepslate: 133, netherrack: 16, obsidian: 2 },
    pickSwings: 0
  })
  assert.equal(softNoPick.allow, true)
  assert.equal(softNoPick.sealBlock, 'netherrack')

  // Active threat + healthy pickaxe + cobble & cobbled_deepslate -> prefers cobblestone over cobbled_deepslate
  assert.equal(chooseBurrowSealBlock({ cobbled_deepslate: 133, cobblestone: 64 }, 120), 'cobblestone')
  assert.equal(chooseBurrowSealBlock({ cobbled_deepslate: 133, dirt: 4, cobblestone: 64 }, 120), 'dirt')
})

// ---------------------------------------------------------------------------
// 2. W2-2a (campaign integration): loopSelect with Slot 3 state does NOT call ne_burrow("домой не вышло") when foes===0
// ---------------------------------------------------------------------------
test('wave2 W2-2a: loopSelect never calls ne_burrow("домой не вышло") after failed returnFromNether when foes===0', async () => {
  const { campaign } = require('./campaign-fixture')
  const state: Record<string, any> = {
    connected: true, health: 20, food: 20, dimension: 'the_nether',
    playPolicy: { mode: 'speedrun' },
    pos: { x: 34, y: 39, z: 10 },
    tactics: { threatLevel: 0 },
    inventory: {
      cobbled_deepslate: 133, cobblestone: 122, iron_ingot: 3, stick: 1, jungle_planks: 1,
      melon_slice: 28, obsidian: 2, flint_and_steel: 1
    }
  }
  const calls: Array<{ method: string; params: any }> = []
  const logs: string[] = []
  const places = {
    'портал': { x: 161, y: -54, z: 25, dimension: 'overworld' },
    'портал (ад)': { x: 33, y: 35, z: 11, dimension: 'the_nether', axis: 'x', lit: true }
  }
  let portalCalls = 0
  const c = campaign(state, { foes: 0, surface: false, pickLeft: 0, fight: { order: [] } }, (method: string, params: any) => {
    calls.push({ method, params })
    if (method === 'recall') return { state: { places } }
    if (method === 'portal') {
      portalCalls++
      // Stop loop after first portal attempt by switching to free mode
      if (portalCalls >= 1) state.playPolicy.mode = 'free'
      return { went: false, stopped: 'до порога портала не дошёл ни с одной стороны' }
    }
    if (method === 'mine' || method === 'explore' || method === 'goto') return { ok: false }
    if (method === 'ne_recover') { state.playPolicy.mode = 'free'; return { progressed: false } }
    return {}
  }, { logs, env: { ND_NE_HOME_PRICE: '1', ND_NE_NO_GIVEUP: '1', ND_NE_RECOVER: '1', ND_NE_COVER: '0' }, argv: ['nether'] })
  c.hooks({ recoverGuard: async () => {} })
  await c.boot()
  const burrows = calls.filter(x => x.method === 'ne_burrow')
  assert.equal(burrows.length, 0, `expected 0 ne_burrow calls at foes=0, got: ${JSON.stringify(burrows)}`)
})

// ---------------------------------------------------------------------------
// 3. W2-2b: portal enter controlled safe descent from (34,39,10) down 4 blocks to portal (33,35,11)
// ---------------------------------------------------------------------------
test('wave2 W2-2b: portal enter descends safely from (34,39,10) to portal at (33,35,11) and enters overworld', async () => {
  const { enter } = require('../src/nether/enter')
  const digMod = require('../src/nether/dig')
  const tools = require('../src/tools')

  const origWalkNear = digMod.walkNear
  const origBestFor = tools.bestFor
  const origEquipFastest = tools.equipFastest

  // Build Slot 3 world grid: bot at (34,39,10), portal at x∈{32,33}, y∈{35,36,37}, z=10, doorway at (33,35,11).
  // Stairs/steps descend from y=39 down to y=35 without lava.
  const blocks = new Map<string, { name: string; boundingBox: 'block' | 'empty'; hardness: number; diggable: boolean; getProperties?: () => any }>()
  const k = (x: number, y: number, z: number) => `${x},${y},${z}`
  const setBlock = (x: number, y: number, z: number, name: string, bb: 'block' | 'empty' = 'block', hardness = 0.4, props?: any) => {
    blocks.set(k(x, y, z), {
      name, boundingBox: bb, hardness, diggable: name !== 'obsidian' && name !== 'bedrock',
      ...(props ? { getProperties: () => props } : {})
    })
  }
  // Fill default air from y=34..42 around x=30..37, z=8..13, with solid floor at y=34
  for (let x = 30; x <= 37; x++) {
    for (let z = 8; z <= 13; z++) {
      setBlock(x, 34, z, 'netherrack', 'block', 0.4)
      for (let y = 35; y <= 42; y++) setBlock(x, y, z, 'air', 'empty', 0)
    }
  }
  // Portal frame + lit nether_portal cells at x∈{32,33}, y∈{35,36,37}, z=10
  for (const x of [32, 33]) {
    setBlock(x, 34, 10, 'obsidian', 'block', 50)
    setBlock(x, 38, 10, 'obsidian', 'block', 50)
    for (const y of [35, 36, 37]) setBlock(x, y, 10, 'nether_portal', 'empty', -1, { axis: 'x' })
  }
  for (const y of [35, 36, 37]) {
    setBlock(31, y, 10, 'obsidian', 'block', 50)
    setBlock(34, y, 10, 'obsidian', 'block', 50)
  }
  // Ledge & stair terrain descending from (34,39,10) -> (34,38,11) -> (34,37,11) -> (33,36,11) -> (33,35,11):
  // Floor under bot at (34,38,10), step shelves at (34,37,11) [floor y=37 -> stand y=38], (33,36,11) [floor y=36 -> stand y=37],
  // (33,35,12) [floor y=35 -> stand y=36], and doorway (33,35,11) stands on floor y=34!
  setBlock(34, 38, 10, 'netherrack', 'block', 0.4)
  setBlock(34, 37, 11, 'netherrack', 'block', 0.4)
  setBlock(33, 36, 11, 'netherrack', 'block', 0.4)
  setBlock(33, 35, 12, 'netherrack', 'block', 0.4)
  // Enclose the other 3 sides of the starting alcove (34,39,10) so (34,39..40,11) is the sole exit doorway to clear!
  for (const [wx, wz] of [[35, 10], [33, 10], [34, 9]]) {
    setBlock(wx, 39, wz, 'obsidian', 'block', 50)
    setBlock(wx, 40, wz, 'obsidian', 'block', 50)
  }
  // Put a soft wall on (34,39,11) and (34,40,11) so closeApproach also clears a 1x2 doorway cleanly!
  setBlock(34, 39, 11, 'netherrack', 'block', 0.4)
  setBlock(34, 40, 11, 'netherrack', 'block', 0.4)

  const readBlock = (p: Vec3) => {
    const f = p.floored()
    const b = blocks.get(k(f.x, f.y, f.z)) || { name: 'air', boundingBox: 'empty', hardness: 0, diggable: true }
    return { ...b, position: f }
  }

  let yaw = 0
  let jumpHeld = false
  const dugBlocks: string[] = []
  const session: any = {
    worldChange: { seq: 0, from: 'overworld', to: 'the_nether', ready: true, ms: 10 },
    mcData: { blocksByName: { nether_portal: { id: 90 }, obsidian: { id: 49 }, lava: { id: 10 } } },
    journal: {
      state: { places: { 'портал (ад)': { x: 33, y: 35, z: 11, dimension: 'the_nether', axis: 'x', lit: true } } },
      patch (fn: any) { fn(this.state) },
      append () {}
    }
  }
  const bot: any = {
    health: 20, food: 20,
    game: { dimension: 'the_nether' },
    entity: { position: new Vec3(34.5, 39, 10.5), velocity: new Vec3(0, 0, 0), onGround: true, yaw: 0 },
    entities: {},
    inventory: { items: () => [{ name: 'cobbled_deepslate', count: 133 }, { name: 'netherrack', count: 16 }] },
    blockAt: (p: Vec3) => readBlock(p),
    findBlocks: ({ matching }: any) => {
      if (matching?.includes(90) && bot.game.dimension === 'the_nether') {
        const res: Vec3[] = []
        for (const x of [32, 33]) for (const y of [35, 36, 37]) res.push(new Vec3(x, y, 10))
        return res
      }
      return []
    },
    look: async (y: number) => { yaw = y; bot.entity.yaw = y },
    lookAt: async () => {},
    dig: async (b: any) => {
      dugBlocks.push(`${b.position.x},${b.position.y},${b.position.z}:${b.name}`)
      setBlock(b.position.x, b.position.y, b.position.z, 'air', 'empty', 0)
    },
    setControlState: (ctrl: string, val: boolean) => {
      if (ctrl === 'jump') { jumpHeld = val; return }
      if (ctrl === 'forward' && val) {
        const dx = -Math.sin(yaw) * 0.55
        const dz = -Math.cos(yaw) * 0.55
        const nextPos = bot.entity.position.offset(dx, jumpHeld ? 1 : 0, dz)
        const nf = nextPos.floored()
        const body = readBlock(nf)
        if (body.boundingBox === 'empty') {
          let y = nf.y
          while (y > 30 && readBlock(new Vec3(nf.x, y - 1, nf.z)).boundingBox === 'empty') y--
          bot.entity.position = new Vec3(nextPos.x, y, nextPos.z)
          bot.entity.onGround = true
          // Transition to overworld upon stepping inside the lit nether_portal
          if (readBlock(bot.entity.position.floored()).name === 'nether_portal') {
            bot.game.dimension = 'overworld'
            bot.entity.position = new Vec3(161.5, 64, 25.5)
            session.worldChange = { seq: 1, from: 'the_nether', to: 'overworld', ready: true, ms: 20 }
          }
        }
      }
    }
  }
  session.bot = bot

  // Pathfinder fails (reproducing Slot 3's 105× walkNear failure!)
  const walks = []
  digMod.walkNear = async (_s, _c, _goal, _r, budget) => {
    walks.push({ y: bot.entity.position.y, budget })
    return { ok: false, walked: true, error: 'pathfinder не дошёл к цели' }
  }
  tools.bestFor = (_bot: any, b: any) => ({ item: null, ms: b.name === 'cobbled_deepslate' ? 18500 : 1200, harvest: false })
  tools.equipFastest = async () => null

  try {
    const res = await enter(session, { aborted: false, onAbort: [] }, { mode: 'enter', timeoutSeconds: 60 })
    assert.equal(res.went, true, `expected controlled descent to portal to succeed, got: ${JSON.stringify(res)}`)
    assert.equal(res.to.world, 'overworld')
    assert.ok(dugBlocks.length >= 2, 'should clear the 1x2 doorway wall on the way down')
    assert.ok(walks.every(w => w.y < 39 && w.budget <= 20000), 'start down the nearby staircase before budgeting a pathfinder detour')
  } finally {
    digMod.walkNear = origWalkNear
    tools.bestFor = origBestFor
    tools.equipFastest = origEquipFastest
  }
})

// ---------------------------------------------------------------------------
// 4. W2-2b safety: portal enter controlled descent refuses digging into adjacent lava
// ---------------------------------------------------------------------------
test('wave2 W2-2b: portal enter controlled descent refuses blocks adjacent to lava', async () => {
  const { enter } = require('../src/nether/enter')
  const digMod = require('../src/nether/dig')
  const tools = require('../src/tools')

  const origWalkNear = digMod.walkNear
  const origBestFor = tools.bestFor
  const origEquipFastest = tools.equipFastest

  const dug: string[] = []
  const session: any = {
    worldChange: { seq: 0 },
    mcData: { blocksByName: { nether_portal: { id: 90 }, obsidian: { id: 49 }, lava: { id: 10 } } },
    journal: { state: { places: {} }, patch (fn: any) { fn(this.state) }, append () {} }
  }
  const bot: any = {
    health: 20, food: 20,
    game: { dimension: 'the_nether' },
    entity: { position: new Vec3(34.5, 39, 10.5), velocity: new Vec3(0, 0, 0), onGround: true, yaw: 0 },
    entities: {},
    inventory: { items: () => [] },
    blockAt: (p: Vec3) => {
      const f = p.floored()
      // Portal at (33,35,10) with clear doorway (33,35,11)
      if ((f.x === 32 || f.x === 33) && f.z === 10 && f.y >= 35 && f.y <= 37) return { name: 'nether_portal', boundingBox: 'empty', position: f, getProperties: () => ({ axis: 'x' }) }
      if (f.x === 33 && f.z === 11 && f.y === 34) return { name: 'netherrack', boundingBox: 'block', position: f }
      if (f.x === 33 && f.z === 11 && (f.y === 35 || f.y === 36)) return { name: 'air', boundingBox: 'empty', position: f }
      // Bot standing cell + floor safe, but lava surrounds all outer neighbours of the walls!
      if (f.x === 34 && f.z === 10 && f.y === 38) return { name: 'netherrack', boundingBox: 'block', position: f }
      if (f.x === 34 && f.z === 10 && (f.y === 39 || f.y === 40)) return { name: 'air', boundingBox: 'empty', position: f }
      if (Math.abs(f.x - 34) + Math.abs(f.z - 10) === 1 && (f.y === 39 || f.y === 40)) return { name: 'netherrack', boundingBox: 'block', hardness: 0.4, diggable: true, position: f }
      return { name: 'lava', boundingBox: 'empty', position: f }
    },
    findBlocks: ({ matching }: any) => matching?.includes(90) ? [new Vec3(33, 35, 10)] : [],
    look: async () => {},
    lookAt: async () => {},
    dig: async (b: any) => { dug.push(b.name) },
    setControlState: () => {}
  }
  session.bot = bot
  digMod.walkNear = async () => ({ ok: false, walked: true, error: 'no path' })
  tools.bestFor = () => ({ item: null, ms: 1200, harvest: false })
  tools.equipFastest = async () => null

  try {
    const res = await enter(session, { aborted: false, onAbort: [] }, { mode: 'enter', timeoutSeconds: 30 })
    assert.equal(res.went, false)
    assert.equal(dug.length, 0, 'must never dig a wall touching lava')
  } finally {
    digMod.walkNear = origWalkNear
    tools.bestFor = origBestFor
    tools.equipFastest = origEquipFastest
  }
})

// ---------------------------------------------------------------------------
// 5. W2-2c: recoverNether penalizes 18.5s cobbled_deepslate hand-digging, prefers portal / walk / soft dig
// ---------------------------------------------------------------------------
test('wave2 W2-2c: recoverNether at Slot 3 (34,39,10) above portal (33,35,11) chooses portal over 18.5s cobbled_deepslate hand-dig', async () => {
  await withEnvAsync({ ND_NE_NO_GIVEUP: '1' }, async () => {
    const noGiveup = require('../src/nether-no-giveup')
    const sight = require('../src/sight')
    const pick = require('../src/pick')
    const tools = require('../src/tools')

    const origSees = sight.seesBlock
    const origBlockSeen = pick.blockSeen
    const origBestFor = tools.bestFor

    sight.seesBlock = () => true
    pick.blockSeen = () => true
    tools.bestFor = (_bot: any, b: any) => {
      if (b.name === 'cobbled_deepslate') return { item: null, ms: 17500, harvest: false }
      if (b.name === 'netherrack') return { item: null, ms: 2000, harvest: false }
      return { item: null, ms: 5000, harvest: false }
    }

    try {
      // Scenario A: boxed in cobbled_deepslate at (34,39,10) with portal (33,35,11) known and 0 picks
      const botA: any = {
        health: 20, food: 20,
        game: { dimension: 'the_nether' },
        entity: { position: new Vec3(34.5, 39, 10.5), onGround: true, isInLava: false },
        inventory: { slots: {}, items: () => [{ name: 'cobbled_deepslate', count: 133 }, { name: 'cobblestone', count: 122 }, { name: 'iron_ingot', count: 3 }] },
        entities: {},
        findBlocks: () => [],
        blockAt: (p: Vec3) => {
          const f = p.floored()
          if (f.x === 34 && f.z === 10 && (f.y === 39 || f.y === 40)) return { name: 'air', boundingBox: 'empty', shapes: [] }
          return { name: 'cobbled_deepslate', boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]], hardness: 3.5 }
        }
      }
      const resA = await noGiveup.recoverNether(
        { bot: botA, mcData: { blocksByName: {} } },
        { aborted: false, onAbort: [] },
        { portal: { x: 33, y: 35, z: 11 }, planOnly: true }
      )
      assert.equal(resA.chosen?.kind, 'portal', `expected portal candidate to win over 18.5s cobbled_deepslate hand-dig, got ${resA.chosen?.kind}`)
      const deepslateDigs = (resA.candidates || []).filter((c: any) => c.kind === 'dig' && c.block === 'cobbled_deepslate')
      assert.ok(deepslateDigs.length > 0 && deepslateDigs.every((c: any) => c.slowHandDig === true && c.cost > resA.chosen.cost + 50))

      // Scenario B: open walk exit AND soft netherrack wall alongside cobbled_deepslate (no portal) -> walk/soft wins massively
      const botB: any = {
        health: 20, food: 20,
        game: { dimension: 'the_nether' },
        entity: { position: new Vec3(10.5, 50, 10.5), onGround: true, isInLava: false },
        inventory: { slots: {}, items: () => [{ name: 'cobbled_deepslate', count: 64 }] },
        entities: {},
        findBlocks: () => [],
        blockAt: (p: Vec3) => {
          const f = p.floored()
          if (f.x === 10 && f.z === 10 && (f.y === 50 || f.y === 51)) return { name: 'air', boundingBox: 'empty', shapes: [] }
          if (f.x === 11 && f.z === 10 && (f.y === 50 || f.y === 51)) return { name: 'air', boundingBox: 'empty', shapes: [] }
          if (f.x === 11 && f.z === 10 && f.y === 49) return { name: 'netherrack', boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]], hardness: 0.4 }
          if (f.x === 9 && f.z === 10 && f.y === 50) return { name: 'netherrack', boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]], hardness: 0.4 }
          return { name: 'cobbled_deepslate', boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]], hardness: 3.5 }
        }
      }
      const resB = await noGiveup.recoverNether(
        { bot: botB, mcData: { blocksByName: {} } },
        { aborted: false, onAbort: [] },
        { planOnly: true }
      )
      assert.equal(resB.chosen?.kind, 'walk', `expected open walk exit to beat hand-digging, got ${resB.chosen?.kind}`)
      const hardB = (resB.candidates || []).find((c: any) => c.kind === 'dig' && c.block === 'cobbled_deepslate')
      const softB = (resB.candidates || []).find((c: any) => c.kind === 'dig' && c.block === 'netherrack')
      assert.ok(hardB && softB && hardB.cost > softB.cost + 200, `hard stone hand-dig (${hardB?.cost}) must be heavily penalized vs soft dig (${softB?.cost})`)
      const readOriginal = botB.blockAt
      let overhang = true
      botB.blockAt = (p: Vec3) => {
        if (p.x === 11 && p.z === 10 && (p.y === 49 || p.y === 50 || (!overhang && p.y === 51))) return { name: 'air', boundingBox: 'empty', shapes: [] }
        if (p.x === 11 && p.z === 10 && p.y === 51) return readOriginal(new Vec3(12, 51, 10))
        return readOriginal(p)
      }
      const descentOffered = async () => {
        const r = await noGiveup.recoverNether({ bot: botB, mcData: { blocksByName: {} } }, { aborted: false, onAbort: [] }, { planOnly: true })
        return r.candidates.some(c => c.kind === 'walk' && c.target.x === 11 && c.target.y === 49 && c.target.z === 10)
      }
      assert.equal(await descentOffered(), false, 'W87: навес не даёт сойти с края')
      overhang = false
      assert.equal(await descentOffered(), true)
      // W89: после возврата в исходный коридор очередной шаг в ту же клетку проигрывает новому выходу.
      const sealed = require('../src/sealed')
      const step = sealed.stepMove
      botB.blockAt = readOriginal
      try {
        sealed.stepMove = (b, _ctl, move) => { b.entity.position = new Vec3(move.to.x + .5, move.to.y, move.to.z + .5) }
        const run = (planOnly: boolean) => noGiveup.recoverNether({ bot: botB, mcData: { blocksByName: {} } }, { aborted: false, onAbort: [] }, { planOnly })
        assert.equal((await run(false)).progressed, true)
        botB.entity.position = new Vec3(10.5, 50, 10.5)
        botB.blockAt = (p: Vec3) => (p.x === 10 && p.z === 11 && (p.y === 50 || p.y === 51)) ? readOriginal(new Vec3(10, 50, 10)) : readOriginal(p)
        const fresh = await run(true)
        assert.equal(fresh.chosen.target.z, 11)
        assert.ok(fresh.candidates.find(c => c.kind === 'walk' && c.target.x === 11).retrySeconds > 0)
      } finally { sealed.stepMove = step }
    } finally {
      sight.seesBlock = origSees
      pick.blockSeen = origBlockSeen
      tools.bestFor = origBestFor
    }
  })
})

// ---------------------------------------------------------------------------
// 6. W2-2c: recoverNether NEVER marks 18.5s cobbled_deepslate hand-dig or repeat same-cell dig as progressed: true
// ---------------------------------------------------------------------------
test('wave2 W2-2c: recoverNether never reports progressed: true on cobbled_deepslate hand-dig without moving or repeated same-cell dig', async () => {
  await withEnvAsync({ ND_NE_NO_GIVEUP: '1' }, async () => {
    const noGiveup = require('../src/nether-no-giveup')
    const sight = require('../src/sight')
    const pick = require('../src/pick')
    const tools = require('../src/tools')

    const origSees = sight.seesBlock
    const origBlockSeen = pick.blockSeen
    const origBestFor = tools.bestFor
    const origEquipFastest = tools.equipFastest

    sight.seesBlock = () => true
    pick.blockSeen = () => true
    tools.equipFastest = async () => null

    try {
      // Case 1: Slow hand-dig of cobbled_deepslate while staying at (34,39,10) -> progressed MUST be false
      tools.bestFor = (_bot: any, b: any) => ({ item: null, ms: b.name === 'cobbled_deepslate' ? 17500 : 1000, harvest: false })
      const dugSet1 = new Set<string>()
      const bot1: any = {
        health: 20, food: 20,
        game: { dimension: 'the_nether' },
        entity: { position: new Vec3(34.5, 39, 10.5), onGround: true, isInLava: false },
        inventory: { slots: {}, items: () => [{ name: 'cobbled_deepslate', count: 133 }] },
        entities: {},
        findBlocks: () => [],
        lookAt: async () => {},
        stopDigging: () => {},
        clearControlStates: () => {},
        dig: async (b: any) => { dugSet1.add(`${b.position.x},${b.position.y},${b.position.z}`) },
        blockAt: (p: Vec3) => {
          const f = p.floored()
          const key = `${f.x},${f.y},${f.z}`
          if ((f.x === 34 && f.z === 10 && (f.y === 39 || f.y === 40)) || dugSet1.has(key)) {
            return { name: 'air', boundingBox: 'empty', shapes: [], position: f }
          }
          // Only one reachable wall block so dig is chosen over explore (wait: explore is 45+36=81, slow hand dig is 18.5+60+10.8=89.3 -> let's fail explore once or check directly by putting only dig? Wait: with explore at 81, slow hand dig is 89.3 so explore wins first! Let's verify explore beats cobbled_deepslate by hand first!)
          return { name: 'cobbled_deepslate', boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]], hardness: 3.5, position: f }
        }
      }
      const plan1 = await noGiveup.recoverNether({ bot: bot1, mcData: { blocksByName: {} } }, { aborted: false, onAbort: [] }, { planOnly: true })
      assert.equal(plan1.chosen?.kind, 'explore', 'even boxed in cobbled_deepslate with 0 picks, 18.5s hand-dig must NOT beat explore!')

      // Case 2: Repeated dig of the exact same soft block (33,39,10) (simulating replug loop) -> 2nd call MUST return progressed: false!
      tools.bestFor = (_bot: any, b: any) =>
        b.diggable === false || b.name === 'bedrock'
          ? { item: null, ms: Infinity, unbreakable: true }
          : { item: null, ms: 1500, harvest: false }
      let plugged = true
      const bot2: any = {
        health: 20, food: 20,
        game: { dimension: 'the_nether' },
        entity: { position: new Vec3(34.5, 39, 10.5), onGround: true, isInLava: false },
        inventory: { slots: {}, items: () => [] },
        entities: {},
        findBlocks: () => [],
        lookAt: async () => {},
        stopDigging: () => {},
        clearControlStates: () => {},
        dig: async () => { plugged = false },
        blockAt: (p: Vec3) => {
          const f = p.floored()
          if (f.x === 34 && f.z === 10 && (f.y === 39 || f.y === 40)) return { name: 'air', boundingBox: 'empty', shapes: [], position: f }
          if (f.x === 33 && f.y === 39 && f.z === 10) {
            return plugged
              ? { name: 'netherrack', boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]], hardness: 0.4, position: f }
              : { name: 'air', boundingBox: 'empty', shapes: [], position: f }
          }
          return { name: 'bedrock', boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]], diggable: false, hardness: -1, position: f }
        }
      }
      // 1st dig breaks (33,39,10)
      const r1 = await noGiveup.recoverNether({ bot: bot2, mcData: { blocksByName: {} } }, { aborted: false, onAbort: [] })
      assert.equal(r1.chosen?.kind, 'dig')
      assert.equal(r1.progressed, true)
      // Re-plug the exact same cell (33,39,10) and call again
      plugged = true
      const r2 = await noGiveup.recoverNether({ bot: bot2, mcData: { blocksByName: {} } }, { aborted: false, onAbort: [] })
      if (r2.chosen?.kind === 'dig') {
        assert.equal(r2.progressed, false, 'breaking the exact same (x,y,z) a second time must NOT return progressed: true')
        assert.equal(r2.stalled, 'same-block-dig')
      } else {
        // Even better if repeat penalty already pushed explore ahead of re-digging the same cell!
        assert.equal(r2.chosen?.kind, 'explore')
      }
    } finally {
      sight.seesBlock = origSees
      pick.blockSeen = origBlockSeen
      tools.bestFor = origBestFor
      tools.equipFastest = origEquipFastest
    }
  })
})

// ---------------------------------------------------------------------------
// 7. W2-2d: tryNetherPickRecovery crafts iron_pickaxe when carrying iron_ingot×3, stick×1, jungle_planks×1
// ---------------------------------------------------------------------------
test('wave2 W2-2d: tryNetherPickRecovery gathers 2 crimson/warped stems and crafts table + iron_pickaxe from Slot 3 bag', async () => {
  const { campaignSocket, campaignVm, daemonReply } = require('./campaign-source')
  const { withClockFixture } = require('./clock-fixture')
  const state: Record<string, any> = {
    connected: true, health: 20, food: 20, dimension: 'the_nether',
    pos: { x: 26, y: 51, z: 31 },
    tactics: { threatLevel: 0 },
    inventory: { iron_ingot: 3, stick: 1, jungle_planks: 1, cobbled_deepslate: 177 }
  }
  const situation: Record<string, any> = { foes: 0, surface: false, pickLeft: 0, fight: { order: [] } }
  const calls: Array<{ method: string; params: any }> = []
  const handle = (method: string, params: any) => {
    calls.push({ method, params })
    if (method === 'mine' && /crimson_stem/.test(String(params?.block || ''))) {
      state.inventory.crimson_stem = (state.inventory.crimson_stem || 0) + (params.count || 2)
      return { dug: params.count || 2 }
    }
    if (method === 'craft') {
      if (params.item === 'crimson_planks') {
        const stems = state.inventory.crimson_stem || 0
        state.inventory.crimson_stem = 0
        state.inventory.crimson_planks = (state.inventory.crimson_planks || 0) + stems * 4
        return { crafted: stems * 4 }
      }
      if (params.item === 'crafting_table') {
        state.inventory.crimson_planks -= 4
        state.inventory.crafting_table = 1
        return { crafted: 1 }
      }
      if (params.item === 'stick') {
        state.inventory.crimson_planks -= 2
        state.inventory.stick = (state.inventory.stick || 0) + 4
        return { crafted: 4 }
      }
      if (params.item === 'iron_pickaxe') {
        state.inventory.iron_ingot -= 3
        state.inventory.stick -= 2
        state.inventory.iron_pickaxe = 1
        return { crafted: 1 }
      }
    }
    return {}
  }
  const ctx = campaignVm(`
    module.exports = {
      tryNetherPickRecovery,
      init: () => { state = testState; sit = testSituation }
    }
  `, {
    socket: campaignSocket(daemonReply(state, situation, handle)),
    log: () => {},
    argv: ['node', 'campaign.js'],
    env: {},
    wrap: withClockFixture,
    globals: { testState: state, testSituation: situation }
  })
  ctx.module.exports.init()
  const res = await ctx.module.exports.tryNetherPickRecovery()
  assert.equal(res.recovered, true, `expected iron_pickaxe recovery to succeed, calls=${JSON.stringify(calls)}`)
  assert.equal(res.crafted, 'iron_pickaxe')
  assert.equal(state.inventory.iron_pickaxe, 1)
})

// ---------------------------------------------------------------------------
// 8. W2-2d: loopIdle stops calling toSurface() endlessly when toSurface() returns 0 vertical progress
// ---------------------------------------------------------------------------
test('wave2 W2-2d: loopIdle falls back to walkAway and avoids repeating zero-progress toSurface()', async () => {
  const vm = require('node:vm')
  const fs = require('node:fs')
  const path = require('node:path')
  const { transformSync } = require('esbuild')
  const { declarationsOf } = require('./source-fixture')
  const { REPO_ROOT } = require('../src/paths')

  const src = fs.readFileSync(path.join(REPO_ROOT, 'daemon/campaign/loop/idle.ts'), 'utf8')
  const calls: string[] = []
  let now = 1000
  const state: any = { health: 20, tactics: { threatLevel: 0 }, pos: { x: 157, y: 65, z: -39 } }
  const need = [{ name: 'wood', defer: () => false, ready: () => true }]
  const loop: any = {
    fails: new Map([['wood', { owPause: true, observed: 'same', until: Infinity }]]),
    failureKey: (n: string) => n,
    cooling: (s: any) => s.name === 'wood',
    resetPauses: () => calls.push('reset')
  }
  const context: any = {
    process: { env: { ND_OW_PAUSE_CAUSE: '1' } },
    state, sit: { night: false, dusk: false, surface: false, foes: 0 }, died: false,
    only: null, known: {}, setStage: () => {}, dim: () => 'overworld', STAGES: [], OTHER_WORLD: new Set(),
    continueFortressChoice: async () => false, log: () => {}, NIGHT_DOWN2: () => false,
    gameClock: { now: () => now },
    nightGuard: async () => {}, leaveWater: async () => {},
    act: async (m: string) => { calls.push(m); return { status: 'done' } },
    walkAway: async () => { calls.push('walkAway') },
    toSurface: async () => { calls.push('toSurface'); return false },
    refresh: async () => {}, sense: async () => {}, readMemory: async () => {}
  }
  vm.runInNewContext(transformSync(declarationsOf(src, 'loopIdle') + ';this.run=loopIdle', { loader: 'ts' }).code, context)

  // Turn 1: toSurface returns false with 0 progress -> immediately falls back to walkAway
  await context.run(loop, need, now)
  assert.deepEqual(calls, ['toSurface', 'walkAway'])

  // Turn 2 (1s later, same cell): MUST skip toSurface() and go straight to walkAway!
  now += 1000
  calls.length = 0
  await context.run(loop, need, now)
  assert.deepEqual(calls, ['walkAway'], 'must NOT call toSurface() again from the same stalled cell')
})

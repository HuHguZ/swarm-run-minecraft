'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { Vec3 } from 'vec3'

function withEnv<T>(vars: Record<string, string | undefined>, fn: () => T): T {
  const saved: Record<string, string | undefined> = {}
  for (const [k, v] of Object.entries(vars)) {
    saved[k] = process.env[k]
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  try { return fn() } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
}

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
// 1. P0-N3: lava-nav.sealOpened plugs ALL visible breaching lava cells (ceiling first)
// ---------------------------------------------------------------------------
test('wave1 P0-N3: lava-nav.sealOpened plugs BOTH ceiling and side-wall lava cells, prioritizing above-feet first', async () => {
  await withEnvAsync({ ND_LAVA_NAV_GUARD: '1' }, async () => {
    const lavaNav = require('../src/lava-nav')
    const D = require('../src/endportal-descent')
    const build = require('../src/build')

    const origSeen = D.seen
    const origPlace = build.placeBlockAt
    const placed: Array<{ x: number; y: number; z: number }> = []

    const ceilingLava = new Vec3(10, 62, 10) // above head (feet at y=60)
    const sideLava = new Vec3(11, 60, 10)    // side wall at feet level
    D.seen = (_bot: any, p: Vec3) => {
      if (p.equals(ceilingLava) || p.equals(sideLava)) return { name: 'lava', boundingBox: 'empty', position: p }
      return { name: 'netherrack', boundingBox: 'block', position: p }
    }
    build.placeBlockAt = async (_bot: any, p: Vec3) => {
      placed.push({ x: p.x, y: p.y, z: p.z })
      return { ok: true }
    }

    try {
      const bot: any = {
        health: 20,
        game: { dimension: 'the_nether' },
        entity: { position: new Vec3(9.5, 60, 10.5), width: 0.6, height: 1.8 }
      }
      const breached = await lavaNav.sealOpened({ bot }, { aborted: false }, [new Vec3(10, 61, 10), new Vec3(10, 60, 10)])
      assert.equal(breached, true)
      assert.equal(placed.length, 2, 'must plug BOTH lava cells, not stop after the first')
      assert.deepEqual(placed[0], { x: 10, y: 62, z: 10 }, 'ceiling lava above feet must be plugged first')
      assert.deepEqual(placed[1], { x: 11, y: 60, z: 10 }, 'side-wall lava must also be plugged')
    } finally {
      D.seen = origSeen
      build.placeBlockAt = origPlace
    }
  })
})

// ---------------------------------------------------------------------------
// 2. P0-N3: nether-cover.closedStep seals lava opened behind wall gold ore immediately
// ---------------------------------------------------------------------------
test('wave1 P0-N3: nether-cover.closedStep immediately calls sealOpened + rewind when wall gold ore reveals lava', async () => {
  await withEnvAsync({ ND_LAVA_NAV_GUARD: '1', ND_COVER_MOUTH_GUARD: '1' }, async () => {
    const NC = require('../src/nether-cover')
    const D = require('../src/endportal-descent')
    const lavaNav = require('../src/lava-nav')
    const fortify = require('../src/fortify')
    const geom = require('../src/navigation/geometry')
    const build = require('../src/build')

    const origSeen = D.seen
    const origDig = D.digCell
    const origWalk = D.walkInto
    const origPlace = D.placeAt
    const origBuildPlace = build.placeBlockAt
    const origFeet = fortify.feetCell
    const origSup = geom.supportAt
    const origRewind = lavaNav.rewind

    let dugOre = false
    let rewound = false
    const plugged: Vec3[] = []
    const orePos = new Vec3(1, 60, 1) // wall gold ore next to N=(1,60,0)
    const lavaBehindOre = new Vec3(1, 60, 2)

    fortify.feetCell = () => new Vec3(0, 60, 0)
    geom.supportAt = () => ({ top: 60 })
    D.walkInto = async () => true
    D.placeAt = async () => true
    build.placeBlockAt = async (_bot: any, p: Vec3) => { plugged.push(p.clone()); return { ok: true } }
    lavaNav.rewind = () => { rewound = true; return true }
    D.digCell = async (_bot: any, _mc: any, p: Vec3) => {
      if (p.equals(orePos)) dugOre = true
      return { ok: true }
    }
    D.seen = (_bot: any, p: Vec3) => {
      if (p.equals(orePos)) return { name: dugOre ? 'air' : 'nether_gold_ore', boundingBox: dugOre ? 'empty' : 'block', position: p }
      if (dugOre && p.equals(lavaBehindOre)) return { name: 'lava', boundingBox: 'empty', position: p }
      if (p.equals(new Vec3(1, 60, 0)) || p.equals(new Vec3(1, 61, 0))) return { name: 'netherrack', boundingBox: 'block', position: p }
      return { name: 'netherrack', boundingBox: 'block', position: p }
    }

    try {
      const bot: any = {
        health: 20,
        game: { dimension: 'the_nether' },
        entity: { position: new Vec3(0.5, 60, 0.5), width: 0.6, height: 1.8, onGround: true },
        blockAt: (p: Vec3) => D.seen(null, p)
      }
      const out: any = { dug: 0, placed: 0, moved: 0, mouths: 0, gold: 0, down: 0, unsealed: 0 }
      const res = await NC.closedStep({ bot, mcData: {} }, { aborted: false }, [1, 0], { goldOk: () => true }, out)
      assert.equal(dugOre, true, 'wall gold ore was dug')
      assert.equal(res.danger, true, 'must return danger immediately upon lava reveal behind gold ore')
      assert.equal(rewound, true, 'must trigger lavaNav.rewind immediately')
      assert.ok(plugged.some(p => p.equals(lavaBehindOre)), 'must attempt to plug lava opened behind wall gold ore')
    } finally {
      D.seen = origSeen
      D.digCell = origDig
      D.walkInto = origWalk
      D.placeAt = origPlace
      build.placeBlockAt = origBuildPlace
      fortify.feetCell = origFeet
      geom.supportAt = origSup
      lavaNav.rewind = origRewind
    }
  })
})

// ---------------------------------------------------------------------------
// 3. P0-N1: Bastion HF.on() / mode='barter' deadlock broken + exitTunnel + digPit fallback
// ---------------------------------------------------------------------------
test('wave1 P0-N1: stepTunnelBarter breaks HF.on() <-> mode=barter deadlock and prefers digPit before digBooth fallback', async () => {
  await withEnvAsync({ ND_BASTION_HYP_FOCUS: '1', ND_BARTER_WALL_BOOTH: '1', ND_BARTER_OPEN_SITE: '0', ND_SEEK_OWN_EXIT: undefined }, async () => {
    const runTrade = require('../src/bastion/run-trade')
    const barterSite = require('../src/bastion/barter-site')
    const towerScan = require('../src/bastion/tower-scan')
    const penTrap = require('../src/bastion/pen-trap')
    const takeGold = require('../src/bastion/take-gold-block')

    const origDigPit = barterSite.digPit
    const origDigBooth = towerScan.digBooth
    const origExit = towerScan.exitTunnel
    const origPenTrade = penTrap.trade
    const origArmGold = takeGold.armGold

    let pitCalls = 0
    let boothCalls = 0
    let exitCalls = 0
    let penTradeCalls = 0

    takeGold.armGold = async () => true
    barterSite.digPit = async () => {
      pitCalls++
      return { kind: 'pit', F: { x: 0, y: 60, z: 0 }, W: { x: 0, y: 62, z: 0 }, M: { x: 0, y: 62, z: 0 }, P: { x: 0, y: 60, z: 0 }, pigs: 2, brutes: 0, sealed: true }
    }
    towerScan.digBooth = async () => { boothCalls++; return null }
    towerScan.exitTunnel = async () => { exitCalls++; return { ok: true } }
    penTrap.trade = async () => { penTradeCalls++; return { spent: 16, pearls: 2, stopped: null, seconds: 10 } }

    try {
      const makeBx = (mode: string) => {
        const bot: any = {
          health: 20, food: 20,
          entity: { position: new Vec3(0.5, 60, 0.5), onGround: true },
          inventory: {
            slots: { 8: { name: 'golden_boots' } },
            items: () => [{ name: 'gold_ingot', count: 32 }]
          },
          entities: {}
        }
        return {
          session: { bot },
          ctl: { aborted: false },
          p: { exit: false },
          bot,
          t0: Date.now(),
          deadline: Date.now() + 300000,
          mode,
          wantPearls: 12,
          wantFire: 0,
          wantObs: 0,
          keep: 0,
          st: { sealed: true, sealedState: { own: new Set(), fails: [] }, sealedDone: true, pitDone: false, pred: new Map(), gold: new Map(), chestSeen: new Map(), looted: new Set(), goldless: false } as any
        }
      }

      // Case A: mode='barter' under HF.on()=true MUST trade at site (digPit) instead of bouncing to seek
      const bxBarter = makeBx('barter')
      await runTrade.stepTunnelBarter(bxBarter)
      assert.equal(pitCalls, 1, 'mode=barter must call digPit instead of bouncing back to seek')
      assert.equal(penTradeCalls, 1, 'must execute penTrade when digPit succeeds')
      assert.equal(boothCalls, 0, 'must NOT unconditionally call digBooth when digPit succeeds')
      assert.notEqual(bxBarter.st.lastBarter, 'торг — на открытом (seek)')

      // Case B: mode='auto' under HF.on()=true MUST call exitTunnel before handing off to seek
      const bxAuto = makeBx('auto')
      await runTrade.stepTunnelBarter(bxAuto)
      assert.equal(exitCalls, 1, 'mode=auto with HF.on() must call exitTunnel before open seek')
      assert.equal(bxAuto.st.lastBarter, 'торг — на открытом (seek)')
    } finally {
      barterSite.digPit = origDigPit
      towerScan.digBooth = origDigBooth
      towerScan.exitTunnel = origExit
      penTrap.trade = origPenTrade
      takeGold.armGold = origArmGold
    }
  })
})

function stubExport(mod: any, key: string, value: any): () => void {
  const desc = Object.getOwnPropertyDescriptor(mod, key)
  Object.defineProperty(mod, key, { value, configurable: true, writable: true, enumerable: true })
  return () => {
    if (desc) Object.defineProperty(mod, key, desc)
    else delete mod[key]
  }
}

// ---------------------------------------------------------------------------
// 4. P0-N1: bastion/defense.ts uses hideDown/boxIn/duel instead of emergencyPillar in brute melee
// ---------------------------------------------------------------------------
test('wave1 P0-N1: bruteDefense prefers hideDown/boxIn/lastStand over emergencyPillar at <=4.5 blocks', async () => {
  await withEnvAsync({ ND_GUARD: '1' }, async () => {
    const defense = require('../src/bastion/defense')
    const guard = require('../src/ne-guard')
    const pearls = require('../src/pearls')

    let pillarCalls = 0
    let duelCalls = 0
    const restores = [
      stubExport(guard, 'holeFits', () => false),
      stubExport(guard, 'hideDown', async () => ({ ok: false })),
      stubExport(guard, 'boxIn', async () => ({ ok: false, why: 'blocked by brute hitbox', left: ['1,60,0'] })),
      stubExport(guard, 'duel', async () => { duelCalls++; return { killed: false } }),
      stubExport(pearls, 'emergencyPillar', async () => { pillarCalls++; return { ok: true } })
    ]

    try {
      const bot: any = {
        health: 18,
        entity: { position: new Vec3(0.5, 60, 0.5), onGround: true },
        inventory: { slots: {}, items: () => [] },
        entities: {}
      }
      const brute: any = { id: 77, name: 'piglin_brute', position: new Vec3(3.5, 60, 0.5), isValid: true }
      const st: any = { brutes: 0, bruteSeen: new Map(), fights: [] }
      const ok = await defense.bruteDefense({ bot }, { aborted: false }, st, brute)
      assert.equal(ok, true)
      assert.equal(pillarCalls, 0, 'must NOT attempt knockback-prone emergencyPillar when brute is at 3 blocks')
      assert.equal(duelCalls, 1, 'must fall back to last-stand duel when shelter fails at melee range')
    } finally {
      for (const r of restores) r()
    }
  })
})

// ---------------------------------------------------------------------------
// 5. P0-N2: No rigid blazeFrPaused gate + blaze-melee L705 unshielded non-freeze + wither engagement
// ---------------------------------------------------------------------------
test('wave1 P0-N2: stages/nether.ts blazeFrPaused never hard-locks blaze stage under default ND_BLZ_FR_RESERVE=1', () => {
  withEnv({ ND_BLZ_FR_RESERVE: '1', ND_BLZ_DODGE: undefined, ND_BLZ_FR_HARD_GATE: undefined }, () => {
    const netherStage = require('../campaign/stages/nether')
    assert.equal(netherStage.blazeFrPaused(), false, 'no rigid "no FR = refuse blazes" gate by default')
  })
})

test('wave1 P0-N2: blaze-melee does NOT freeze unshielded on charged blaze and engages wither_skeleton at 4 bl.', async () => {
  await withEnvAsync({ ND_BLAZE_MELEE: '1', ND_BLZ_DODGE: '0', ND_BLZ_REFLEX: '0', ND_BLZ_COVER: '0', ND_BLAZE_SKELETON: '0', ND_BLZ_MELEE_CLEAR: '0' }, async () => {
    const { meleeCamp } = require('../src/blaze-melee')
    const blaze = require('../src/blaze')
    const combat = require('../src/combat')
    const pick = require('../src/pick')
    const items = require('../src/items')

    const phases: string[] = []
    let goalsSet: any[] = []
    const ctl = { aborted: false }
    let ticks = 0

    const wither = { id: 2, name: 'wither_skeleton', height: 2.4, position: new Vec3(4.2, 60, 0.5), isValid: true }
    const chargedBlaze = { id: 3, name: 'blaze', height: 1.8, position: new Vec3(8.5, 60, 0.5), isValid: true }

    const restores = [
      stubExport(combat, 'makeShield', () => ({
        stats: { worn: false }, // NO SHIELD!
        wear: async () => {},
        raise: async () => {},
        watch: () => {},
        report: () => ({ worn: false })
      })),
      stubExport(blaze, 'makeRadar', () => ({
        charged: () => true,
        incoming: () => [],
        quietFor: () => 500,
        stop: () => {},
        stats: { balls: 0, offMax: 0, offN: 0, offSum: 0, lagN: 0, lagSum: 0 }
      })),
      stubExport(blaze, 'hasEffect', () => false),
      stubExport(blaze, 'drinkable', () => false),
      stubExport(blaze, 'fightMoves', () => ({})),
      stubExport(blaze, 'seesMe', () => true),
      stubExport(blaze, 'droppedRods', () => 0),
      stubExport(blaze, 'reachTo', (bot: any, e: any) => bot.entity.position.distanceTo(e.position)),
      stubExport(blaze, 'liveBlazes', () => [chargedBlaze]),
      stubExport(pick, 'canHit', () => false),
      stubExport(items, 'bestWeapon', () => null)
    ]

    const bot: any = {
      health: 18, food: 20,
      entity: { position: new Vec3(0.5, 60, 0.5), velocity: new Vec3(0, 0, 0), onGround: true, isInWater: false },
      inventory: { slots: {}, items: () => [] },
      entities: { 2: wither, 3: chargedBlaze },
      registry: { blocksByName: {} },
      blockAt: () => ({ name: 'nether_bricks', boundingBox: 'block' }),
      pathfinder: {
        movements: {},
        setMovements() {},
        isMoving: () => false,
        setGoal(g: any) { if (g) goalsSet.push(g); if (++ticks >= 3) ctl.aborted = true }
      },
      lookAt: async () => {},
      setControlState() {},
      on() {},
      removeListener() {}
    }

    try {
      // 1) Wither skeleton at 4.2 bl. must be engaged instead of ignored!
      const res1 = await meleeCamp({ bot }, ctl, {
        spawner: null, want: 6, deadline: Date.now() + 2000, dead: new Set(),
        setPhase: (ph: string) => phases.push(ph)
      })
      assert.ok(phases.includes('бой: иссушитель'), `expected wither engagement phase, got: ${phases.join(', ')}`)
      assert.ok((res1.groundEngages || 0) >= 1, 'must record groundFoe engagement')

      // 2) Now remove wither_skeleton, keep charged blaze with NO shield: must NOT freeze in phase 'щит'!
      phases.length = 0
      goalsSet = []
      ticks = 0
      ctl.aborted = false
      bot.entities = { 3: chargedBlaze }
      bot.pathfinder.setGoal = (g: any) => { if (g) goalsSet.push(g); if (++ticks >= 2) ctl.aborted = true }
      setTimeout(() => { ctl.aborted = true }, 250)
      await meleeCamp({ bot }, ctl, {
        spawner: new Vec3(10, 60, 0), want: 6, deadline: Date.now() + 1000, dead: new Set(),
        setPhase: (ph: string) => phases.push(ph)
      })
      assert.equal(phases.includes('щит'), false, `unshielded bot must NEVER freeze in phase 'щит', got: ${phases.join(', ')}`)
    } finally {
      for (const r of restores) r()
    }
  })
})

// ---------------------------------------------------------------------------
// 6. P0-N4: nether-no-giveup.ts refuses to dig open sealed shelter wall toward remembered brute
// ---------------------------------------------------------------------------
test('wave1 P0-N4: recoverNether does not dig open sealed shelter wall toward remembered brute at low HP', async () => {
  await withEnvAsync({ ND_NE_NO_GIVEUP: '1', ND_BRUTE_MEMORY: '1' }, async () => {
    const noGiveup = require('../src/nether-no-giveup')
    const bruteMem = require('../src/brute-memory')
    const sight = require('../src/sight')
    const pick = require('../src/pick')
    const tools = require('../src/tools')

    const origSees = sight.seesBlock
    const origBlockSeen = pick.blockSeen
    const origBestFor = tools.bestFor
    const origObserve = bruteMem.observe
    const origSpots = bruteMem.spots
    const origRiskNear = bruteMem.riskNear
    const origPenalty = bruteMem.penalty

    sight.seesBlock = () => true
    pick.blockSeen = () => true
    tools.bestFor = () => ({ ms: 200, harvest: true })
    bruteMem.observe = () => {}
    bruteMem.spots = () => [{ id: 11, x: 4, y: 60, z: 0, seenAt: Date.now(), firstSeenAt: Date.now() }]
    bruteMem.riskNear = (_bot: any, p: any) => ({ count: p.x >= 0 ? 1 : 0, nearest: 4 })
    bruteMem.penalty = (_bot: any, p: any) => (p.x >= 0 ? 80 : 0)

    try {
      const bot: any = {
        health: 10, food: 18,
        game: { dimension: 'the_nether' },
        entity: { position: new Vec3(0.5, 60, 0.5), onGround: true, isInLava: false },
        inventory: { slots: {}, items: () => [{ name: 'stone_pickaxe', count: 1 }, { name: 'netherrack', count: 32 }] },
        entities: {},
        findBlocks: () => [],
        blockAt: (p: Vec3) => {
          const f = p.floored()
          if (f.x === 0 && f.z === 0 && (f.y === 60 || f.y === 61)) return { name: 'air', boundingBox: 'empty', shapes: [] }
          return { name: 'netherrack', boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]] }
        }
      }
      const res = await noGiveup.recoverNether({ bot, mcData: { blocksByName: {} } }, { aborted: false, onAbort: [] }, { planOnly: true })
      assert.equal(res.chosen?.kind, 'observe', `expected safe observe inside sealed shelter, got ${res.chosen?.kind} at ${JSON.stringify(res.chosen?.target)}`)
      const eastDig = (res.candidates || []).find((c: any) => c.kind === 'dig' && c.target?.x === 1)
      assert.equal(eastDig, undefined, 'must forbid digging the wall facing a remembered brute at HP 10')
    } finally {
      sight.seesBlock = origSees
      pick.blockSeen = origBlockSeen
      tools.bestFor = origBestFor
      bruteMem.observe = origObserve
      bruteMem.spots = origSpots
      bruteMem.riskNear = origRiskNear
      bruteMem.penalty = origPenalty
    }
  })
})

// ---------------------------------------------------------------------------
// 7. P0-N5: pearls/barter collects valuable drops mid-loop under BF.enabled() + nether-supply soft pricing & low-HP craft
// ---------------------------------------------------------------------------
test('wave1 P0-N5: pearls/barter collects dropped ender_pearl mid-loop even when BF.enabled()=true and no custom p.collect', async () => {
  await withEnvAsync({ ND_BARTER_FLOW: '1' }, async () => {
    const { barter } = require('../src/pearls/barter')
    const common = require('../src/pearls/common')
    const pick = require('../src/pick')
    const guard = require('../src/ne-guard')

    let collected = 0
    let ingots = 4
    let pearls = 0
    const ctl = { aborted: false }
    const pearlDrop: any = {
      id: 99, name: 'item', position: new Vec3(1.5, 60, 0.5), isValid: true,
      getDroppedItem: () => ({ name: 'ender_pearl', count: 2 })
    }
    const piglin: any = {
      id: 50, name: 'piglin', position: new Vec3(1.5, 60, 0.5), isValid: true,
      metadata: [], equipment: []
    }

    const bot: any = {
      health: 20,
      game: { dimension: 'the_nether' },
      registry: { entitiesByName: { piglin: { metadataKeys: ['flags', 'baby', 'mob_flags'] } } },
      entity: { position: new Vec3(0.5, 60, 0.5) },
      entities: { 50: piglin, 99: pearlDrop },
      inventory: {
        slots: { 8: { name: 'golden_boots' } },
        items: () => [
          ...(ingots > 0 ? [{ name: 'gold_ingot', count: ingots, type: 1 }] : []),
          ...(pearls > 0 ? [{ name: 'ender_pearl', count: pearls, type: 2 }] : [])
        ]
      },
      equip: async () => {},
      lookAt: async () => {},
      activateEntity: async () => { ingots--; bot.entities[99] = pearlDrop }
    }

    const restores = [
      stubExport(common, 'seesMob', () => true),
      stubExport(pick, 'aim', () => ({ point: new Vec3(1.5, 61.2, 0.5) })),
      stubExport(guard, 'busy', () => false),
      stubExport(guard, 'hot', () => null),
      stubExport(guard, 'attach', () => null),
      stubExport(common, 'pickUp', async () => {
        collected++
        if (bot.entities[99]) { delete bot.entities[99]; pearls += 2 }
        ctl.aborted = true
        return 1
      })
    ]

    try {
      const res = await barter({ bot }, ctl, { count: 4, timeoutSeconds: 30, adults: () => [piglin] })
      assert.ok(collected >= 1, 'must collect valuable ender_pearl mid-loop under BF.enabled()')
      assert.equal(res.pearls, 2, 'pearls gained from mid-loop collection')
    } finally {
      for (const r of restores) r()
    }
  })
})

test('wave1 P0-N5: nether-supply allows low-HP in-pocket crafting by default and soft distance-priced swings', async () => {
  await withEnvAsync({ ND_GRAPH_HP_PRICE: undefined, ND_NE_TOOLS_SOFT: undefined }, async () => {
    const { netherToolsReady, replenishNetherTools } = require('../src/campaign/nether-supply')
    const base = { dimension: 'the_nether', health: 7, inventory: { stone_pickaxe: 1, cobblestone: 12 }, pickSwings: 90 }
    // Distance-priced: 25 blocks away needs ~60 swings; 90 swings with no sticks to craft is ready!
    assert.equal(netherToolsReady(base, { taskDistance: 25 }), true, '90 swings for 25-block task should be ready')
    assert.equal(netherToolsReady(base, { taskDistance: 150 }), false, '90 swings for 150-block task needs more')

    // Low HP (7 HP) with carried table + sticks + cobble crafts stone_pickaxe without walking for stems!
    const inv: Record<string, number> = { stone_pickaxe: 1, cobblestone: 12, stick: 4, crafting_table: 1 }
    let swings = 60
    const crafted: string[] = []
    const walked: string[] = []
    const res = await replenishNetherTools({
      observe: async () => ({ dimension: 'the_nether', health: 7, inventory: { ...inv }, pickSwings: swings }),
      act: async (m: string) => { walked.push(m) },
      craft: async (item: string) => {
        crafted.push(item)
        if (item === 'stone_pickaxe') { inv.stone_pickaxe++; inv.cobblestone -= 3; inv.stick -= 2; swings += 131; return true }
        return false
      },
      now: () => 1000,
      interrupted: () => false,
      log: () => {}
    })
    assert.equal(res.ready, true, 'must reach ready via in-pocket crafting at 7 HP')
    assert.ok(crafted.includes('stone_pickaxe'), 'must craft stone_pickaxe at 7 HP')
    assert.equal(walked.length, 0, 'must NOT walk/mine at 7 HP')
  })
})

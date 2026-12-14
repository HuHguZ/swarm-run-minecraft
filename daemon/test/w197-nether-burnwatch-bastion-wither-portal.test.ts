'use strict'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as vm from 'node:vm'
import { transformSync } from 'esbuild'
import { REPO_ROOT } from '../src/paths'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import * as gameClock from '../src/game-clock'

function withFreshModule<T> (relFromTest: string, mocks: Record<string, any>, run: (mod: any) => Promise<T> | T): Promise<T> {
  const targetId = require.resolve(relFromTest)
  const targetDir = path.dirname(targetId)
  const saved = new Map<string, any>()
  const touched: string[] = [targetId]
  saved.set(targetId, require.cache[targetId])
  for (const [spec, exportsObj] of Object.entries(mocks)) {
    const resolved = spec.startsWith('.') ? require.resolve(path.resolve(targetDir, spec)) : require.resolve(spec)
    if (!saved.has(resolved)) {
      saved.set(resolved, require.cache[resolved])
      touched.push(resolved)
    }
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: exportsObj } as any
  }
  delete require.cache[targetId]
  const loaded = require(targetId)
  return Promise.resolve().then(() => run(loaded)).finally(() => {
    for (const id of touched) {
      const prev = saved.get(id)
      if (prev) require.cache[id] = prev
      else delete require.cache[id]
    }
  })
}

function patchExports (modPath: string, overrides: Record<string, any>): () => void {
  const resolved = require.resolve(modPath)
  const orig = require(modPath)
  const entry = require.cache[resolved]
  const origExports = entry?.exports
  const clone: Record<string, any> = {}
  for (const k of Object.keys(orig)) clone[k] = orig[k]
  Object.assign(clone, overrides)
  if (entry) entry.exports = clone
  return () => {
    if (entry) entry.exports = origExports
  }
}

function extractFunctionSource (filePath: string, fnName: string): string {
  const src = fs.readFileSync(filePath, 'utf8')
  const re = new RegExp(`(?:async\\s+)?function\\s+${fnName}\\s*\\(`)
  const m = re.exec(src)
  assert.ok(m, `function ${fnName} not found in ${filePath}`)
  let i = src.indexOf('{', m.index)
  let depth = 0
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') {
      depth--
      if (depth === 0) return src.slice(m.index, i + 1)
    }
  }
  throw new Error(`unclosed function ${fnName}`)
}

describe('Wave 197 Nether burn-watch, bastion descent/breach, Wither cover & OW portal cliff guard (behavioral)', () => {
  it('W197-1: needsBurnBail triggers at hp<=14 burning without FR, legTo aborts covered bore via 200ms burn-watch, and highLook skips', async () => {
    const legs = require('../src/fortress/legs') as typeof import('../src/fortress/legs')
    const lookMod = require('../src/fortress/look') as typeof import('../src/fortress/look')

    let hasFr = false
    let boreAbortedByWatch = false
    const restorePotions = patchExports('../src/blaze/potions', { hasEffect: () => hasFr })
    const restoreGold = patchExports('../src/bastion/take-gold-block', { goldWorn: () => true })
    const restoreEyes = patchExports('../src/perception/eyes', { entities: () => [] })
    const restoreSenses = patchExports('../src/perception/senses', { heard: () => [] })
    const restoreNC = patchExports('../src/nether-cover', {
      closedBore: async (_s: any, sub: any) => {
        await new Promise(r => setTimeout(r, 320))
        boreAbortedByWatch = !!sub.aborted
        return { ok: false, dug: 1, moved: 0, why: sub.aborted ? 'aborted' : 'done' }
      }
    })
    const restoreBuild = patchExports('../src/build', {
      towerUp: async () => { throw new Error('highLook must NOT build tower when burning without FR') }
    })

    try {
      const bot: any = {
        game: { dimension: 'the_nether' },
        entity: { position: new Vec3(64, 73, 20), onGround: true, onFire: true, metadata: [0x01] },
        health: 14,
        inventory: { items: () => [], slots: [null, null, null, null, null, null, null, null, { name: 'golden_boots' }] },
        blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
        on: () => {},
        removeListener: () => {},
        pathfinder: { setGoal: () => {} }
      }

      assert.equal(legs.needsBurnBail(bot), true, 'burning without FR at hp=14 must trigger needsBurnBail')
      hasFr = true
      assert.equal(legs.needsBurnBail(bot), false, 'burning WITH FR at hp=14 must NOT trigger needsBurnBail')
      hasFr = false

      const hl = await lookMod.highLook({ bot }, { aborted: false, onAbort: [] }, async () => ({ seen: 0 }))
      assert.match(String(hl.skipped || ''), /огонь без огнестойкости/, 'highLook must skip immediately when burning without FR')

      bot.health = 20
      bot.entity.onFire = false
      bot.entity.metadata = [0]
      setTimeout(() => {
        bot.health = 13
        bot.entity.onFire = true
        bot.entity.metadata = [0x01]
      }, 60)
      const res: any = await legs.legTo(
        { bot, mcData: {}, journal: { state: {} } },
        { aborted: false, onAbort: [] },
        80,
        20,
        gameClock.now() + 10000,
        { strictCover: true }
      )
      assert.equal(boreAbortedByWatch, true, '200ms burn-watch must abort closedBore sub-controller when burning without FR at hp=13')
      assert.equal(res.ok, false)
      assert.equal(res.burnAbort, true, 'legTo must return burnAbort=true when covered bore aborts on fire')
    } finally {
      restorePotions()
      restoreGold()
      restoreEyes()
      restoreSenses()
      restoreNC()
      restoreBuild()
    }
  })

  it('W197-2: descendBastionLedge aborts immediately on TACTICAL without retrying alternate directions or shaft', async () => {
    const file = path.join(REPO_ROOT, 'daemon', 'campaign', 'stages', 'nether.ts')
    const fnSrc = extractFunctionSource(file, 'descendBastionLedge')
      .replace(/depth:\s*number,\s*timeoutSeconds:\s*number,\s*startDirection\?:\s*string/, 'depth, timeoutSeconds, startDirection')
      .replace(/new Set<string>/g, 'new Set')
    const calls: any[] = []
    const ctx = vm.createContext({
      died: false,
      dim: () => 'the_nether',
      act: async (method: string, params: any) => {
        calls.push({ method, params })
        return {
          status: 'interrupted',
          code: 'TACTICAL',
          detail: { steps: 1, ledge: { other: 'east' }, stopped: 'mode=shaft' }
        }
      }
    })
    vm.runInContext(fnSrc, ctx)
    const res = await (ctx as any).descendBastionLedge(24, 120, 'south')
    assert.equal(calls.length, 1, 'descendBastionLedge must stop after 1st TACTICAL interrupt without retrying east or shaft')
    assert.equal(res.interrupted, true)
  })

  it('W197-3: sealed-gold/route promotes safe thin bastion walls up to cap 12 without overflowing S.fails', async () => {
    const routeMod = require('../src/bastion/sealed-gold/route') as typeof import('../src/bastion/sealed-gold/route')
    const me = new Vec3(24, 58, 104)
    const bot: any = {
      entity: { position: me, yaw: 0, pitch: 0, onGround: true },
      health: 20,
      food: 20,
      entities: {},
      inventory: { items: () => [{ name: 'cobblestone', count: 32 }], slots: [null, null, null, null, null, null, null, null, { name: 'golden_boots' }] },
      blockAt: () => ({ name: 'polished_blackstone_bricks', boundingBox: 'block' }),
      clearControlStates: () => {},
      pathfinder: { setGoal: () => {} }
    }
    const S: any = {
      honest: true,
      own: new Set([`${me.x},${me.y},${me.z}`]),
      exposed: false,
      walkFails: 0,
      fails: [],
      badStarts: new Set(),
      view: null
    }
    const st: any = {
      sealed: true,
      breach: true,
      goldless: false,
      pred: new Map(),
      skip: new Map(),
      sealedState: S
    }
    const SL: any = {
      AIR: 0,
      UNKNOWN: 3,
      key: (x: number, y: number, z: number) => `${x},${y},${z}`,
      keyV: (p: any) => `${p.x},${p.y},${p.z}`,
      bodyCells: () => [me],
      classOf: () => 1,
      worldView: () => ({ cls: () => 1 }),
      adjacentGoal: () => () => false,
      manhattan: () => () => 8,
      fillerCount: () => 32,
      localAir: () => new Set(),
      plan: () => ({ ok: true, start: me, path: [{ kind: 'step', to: me.offset(1, 0, 0), clear: [] }], nodes: 10 }),
      execute: async () => ({ ok: false, done: 0, why: 'новый проём после вскрытия у 23,56,104; закладка да' })
    }
    const tk: any = {
      tg: [{ k: '28,44,110', pos: new Vec3(28, 44, 110), rank: 0 }],
      minRank: 0
    }
    const restoreNC = patchExports('../src/nether-cover', { blind: () => false })
    try {
      await routeMod.sgRoute({ bot, session: { bot }, ctl: { aborted: false, onAbort: [] }, st, S, SL, deadline: gameClock.now() + 60000 } as any, tk)
      await routeMod.sgRoute({ bot, session: { bot }, ctl: { aborted: false, onAbort: [] }, st, S, SL, deadline: gameClock.now() + 60000 } as any, tk)
      assert.equal(S.openBreachStops, 2)
      assert.equal(S.openBreachPromos || 0, 0)
      const failsBeforePromo = S.fails.length
      await routeMod.sgRoute({ bot, session: { bot }, ctl: { aborted: false, onAbort: [] }, st, S, SL, deadline: gameClock.now() + 60000 } as any, tk)
      assert.equal(S.openBreachPromos, 1, '1st thin-wall promo triggers on 3rd openCell stop')
      assert.equal(S.allowMidBreach, true)
      assert.equal(S.forceBreach, true)
      assert.equal(S.fails.length, failsBeforePromo, 'promoted openCell stop must pop from S.fails')

      // Verify widened cap allows promotions past old cap 8 (up to 12)
      S.openBreachPromos = 9
      S.allowMidBreach = false
      S.forceBreach = false
      S.openBreachStops = 1
      await routeMod.sgRoute({ bot, session: { bot }, ctl: { aborted: false, onAbort: [] }, st, S, SL, deadline: gameClock.now() + 60000 } as any, tk)
      assert.equal(S.openBreachPromos, 10, 'thin-wall promo cap must extend past 8 up to 12')
      assert.equal(S.allowMidBreach, true)
    } finally {
      restoreNC()
    }
  })

  it('W197-4: nether-cover coverHere places diagonal y+2 lintels against wither_skeleton and towers up 3 blocks if unsealed after hit', async () => {
    const me = new Vec3(-70, 74, 148)
    const placedCells: string[] = []
    let towered = 0
    const bot: any = {
      entity: { position: me.clone(), onGround: true, velocity: new Vec3(0, 0, 0), effects: {} },
      health: 15,
      registry: { effectsByName: { wither: { id: 20 } } },
      entities: {
        11: { id: 11, name: 'wither_skeleton', isValid: true, position: new Vec3(-68, 74, 150) }
      },
      inventory: { items: () => [{ name: 'netherrack', count: 64 }, { name: 'stone_pickaxe', count: 1 }], slots: [] },
      blockAt: (p: any) => (p.y <= 73 ? { name: 'nether_bricks', boundingBox: 'block', position: p } : { name: 'air', boundingBox: 'empty', position: p }),
      clearControlStates: () => {},
      pathfinder: { setGoal: () => {} }
    }

    await withFreshModule('../src/nether-cover', {
      './endportal-descent': {
        SPIRAL: [[1, 0], [0, 1], [-1, 0], [0, -1]],
        seen: (_bot: any, p: any) => (p.y <= 73 ? { name: 'nether_bricks', boundingBox: 'block', position: p } : { name: 'air', boundingBox: 'empty', position: p }),
        placeAt: async (_bot: any, p: any) => {
          placedCells.push(`${p.x},${p.y},${p.z}`)
          if (p.y === 76) return true
          bot.health = 10
          return false
        },
        waterSource: () => false
      },
      './build': {
        towerUp: async (b: any, _ctl: any, n: number) => {
          towered = n
          b.entity.position = b.entity.position.offset(0, n, 0)
          return { ok: true, placed: n }
        }
      },
      './fortify': { feetCell: (b: any) => b.entity.position.floored() }
    }, async (NC) => {
      const res: any = await NC.coverHere({ bot }, { aborted: false, onAbort: [] })
      assert.ok(placedCells.includes('-69,76,148'), `primary y+2 lintel (+X) must be placed: ${JSON.stringify(placedCells)}`)
      assert.ok(placedCells.includes('-70,76,149'), `secondary y+2 lintel (+Z) must be placed for diagonal Wither: ${JSON.stringify(placedCells)}`)
      assert.equal(towered, 3, 'unsealed coverHere against close wither_skeleton must towerUp 3 blocks out of melee reach')
      assert.equal(res.sealed, true)
      assert.equal(res.how, 'столб от иссушителя')
    })
  })

  it('W197-5: Overworld portal(enter) cliff guard blocks 52-block drop and enterNether deep portal descent uses maxFallHp:0 & ledge.other', async () => {
    const botPos = new Vec3(183.5, -2, 314.5)
    let fellOffCliff = false
    const bot: any = {
      entity: { position: botPos.clone(), yaw: 0, pitch: 0, onGround: true, velocity: new Vec3(0, 0, 0), height: 1.62 },
      game: { dimension: 'overworld', minY: -64, height: 384 },
      health: 20,
      food: 20,
      entities: {},
      inventory: { items: () => [], slots: [] },
      registry: { blocksByName: { nether_portal: { id: 90 } } },
      findBlocks: () => [new Vec3(184, -54, 310)],
      blockAt: (p: any) => {
        const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z)
        if (x === 184 && y >= -54 && y <= -52 && z === 310) return { name: 'nether_portal', boundingBox: 'empty', position: new Vec3(x, y, z), getProperties: () => ({ axis: 'x' }) }
        if (y === -55) return { name: 'deepslate', boundingBox: 'block', position: new Vec3(x, y, z) }
        if (x === 183 && y === -3 && z === 314) return { name: 'stone', boundingBox: 'block', position: new Vec3(x, y, z) }
        return { name: 'air', boundingBox: 'empty', position: new Vec3(x, y, z) }
      },
      lookAt: async () => {},
      look: async () => {},
      on: () => {},
      removeListener: () => {},
      setControlState: (ctrl: string, val: boolean) => {
        if (ctrl === 'forward' && val) fellOffCliff = true
      },
      clearControlStates: () => {},
      pathfinder: { setGoal: () => {}, isMoving: () => false }
    }

    await withFreshModule('../src/nether/enter', {
      './dig': {
        walkNear: async () => ({ ok: false, error: 'no path' }),
        sleep: async () => {},
        inReach: () => false,
        clearCells: async () => ({ ok: true })
      },
      './walk': {
        walkToward: async () => ({ ok: false, error: 'no path' })
      },
      '../sight': { seesBlock: () => true },
      '../pick': { blockSeen: () => true }
    }, async (enterMod) => {
      await enterMod.enter(
        {
          bot,
          mcData: { blocksByName: { nether_portal: { id: 90 } } },
          journal: { state: { places: { 'портал (верхний мир)': { x: 184, y: -54, z: 310, dimension: 'overworld' } } }, patch: () => {} }
        },
        { aborted: false, onAbort: [] },
        { timeoutSeconds: 5 }
      )
      assert.equal(fellOffCliff, false, 'Overworld portal(enter) must NOT step forward off a 52-block cliff drop!')
    })

    // Part B: enterNether deep portal staged descent passes maxFallHp:0 and uses detail.ledge.other
    const tripFile = path.join(REPO_ROOT, 'daemon', 'campaign', 'nether-trip.ts')
    const enterSrc = transformSync(extractFunctionSource(tripFile, 'enterNether'), { loader: 'ts' }).code
    const actCalls: any[] = []
    let curY = -2
    const vmCtx = vm.createContext({
      process: { env: {} },
      died: false,
      strategyInterrupted: false,
      known: { portal: { x: 184, y: -54, z: 310 }, bastions: [] },
      state: { pos: { x: 183, y: curY, z: 314 }, health: 20, food: 20, playPolicy: { mode: 'speedrun' }, inventory: { stone_pickaxe: 1, flint_and_steel: 1 } },
      sit: { surface: false, foes: 0, inWater: false, night: false, dusk: false, pickLeft: 100 },
      FOOD: /cooked/,
      RAW: /raw/,
      dim: () => 'overworld',
      lighter: () => true,
      have: (p: any) => {
        if (typeof p === 'string') return p === 'flint_and_steel' ? 1 : 0
        if (p && typeof p.test === 'function' && p.test('stone_pickaxe')) return 1
        return 0
      },
      owFastTrack: () => true,
      foodReturnOffer: () => ({ forage: 999, repeat: 0 }),
      netherFoodNeed: () => 0,
      log: () => {},
      refresh: async () => { vmCtx.state.pos.y = curY },
      sense: async () => {},
      goToward: async () => true,
      act: async (method: string, params: any) => {
        actCalls.push({ method, params })
        if (method === 'tunnel' && params.direction === 'down') return { status: 'done', detail: {} }
        if (method === 'dig_down' && !params.direction) {
          return { status: 'done', detail: { steps: 0, ledge: { other: 'east' } } }
        }
        if (method === 'dig_down' && params.direction === 'east') {
          curY = -52
          return { status: 'done', detail: { steps: 16 } }
        }
        if (method === 'portal') return { status: 'done', detail: {} }
        return { status: 'done', detail: {} }
      },
      gameClock: { now: () => 10000 }
    })
    vm.runInContext(enterSrc, vmCtx)
    await (vmCtx as any).enterNether(true).catch(() => null)
    const digCalls = actCalls.filter(c => c.method === 'dig_down')
    assert.ok(digCalls.length >= 2, `expected dig_down retry via ledge.other (east), got ${JSON.stringify(digCalls)}`)
    assert.equal(digCalls[0].params.maxFallHp, 0, 'dig_down over deep portal must pass maxFallHp: 0')
    assert.equal(digCalls[1].params.direction, 'east', 'dig_down retry must use detail.ledge.other = east')
    assert.equal(digCalls[1].params.maxFallHp, 0, 'dig_down retry must pass maxFallHp: 0')
  })
})

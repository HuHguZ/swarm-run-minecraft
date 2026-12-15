'use strict'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { REPO_ROOT } from '../src/paths'

describe('Wave 53 Nether: 72-ingot s1 low-pick escape & barter iron, 63-ingot Visit #1 batch, and Treasure top_wall y>=80 priority', () => {
  it('W53-1: stages/nether.ts checks hasLowPickEscape before nether_tunnel escape, and bastion/run.ts allows barterIronOk only for mode=barter or >=36 gold', async () => {
    const netherSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/campaign/stages/nether.ts'), 'utf8')
    assert.match(netherSrc, /const hasLowPickEscape = have\(\/\^\(stone\|wooden\|golden\)_pickaxe\$\/\) > 0/)
    assert.match(netherSrc, /if \(!hasLowPickEscape\) \{\s*await goToward\(\{ x: tx, y: state\.pos\.y, z: tz \}, 8, 1, null\)/)

    const { watchDamage, closeRun } = require('../src/bastion/run')
    const fullIron = { name: 'iron_pickaxe', type: 1, maxDurability: 250, durabilityUsed: 0 }
    const goldStack = { name: 'gold_ingot', type: 2, count: 72 }
    const dug: Array<{ reserve: any }> = []
    const bot: any = {
      health: 20,
      heldItem: fullIron,
      entity: { id: 1, position: { x: -109, y: 43, z: 18 } },
      entities: {},
      inventory: { items: () => [fullIron, goldStack] },
      _client: { on() {}, removeListener() {} },
      on() {},
      removeListener() {},
      equip: async (it: any) => { bot.heldItem = it },
      dig: async () => { dug.push({ reserve: bot._ndBastionSearchReserve }) }
    }
    const bx: any = { session: { bot, mcData: {} }, bot, mode: 'barter', st: { pred: new Map(), gold: new Map(), hurts: [] }, t0: Date.now() }
    watchDamage(bx)
    try {
      await bot.dig({ name: 'blackstone', hardness: 1.5, material: 'mineable/pickaxe' })
      assert.equal(dug[0].reserve, false, 'mode=barter with 72 ingots & 250-swing iron_pickaxe must allow digging barter exit/booth')
    } finally {
      closeRun(bx)
    }
  })

  it('W53-2: bastion/run-trade.ts batches up to 63 ingots (7 blocks) in Visit #1 when pickSwings > 60 and pearls < 8', () => {
    const tradeSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/run-trade.ts'), 'utf8')
    assert.match(tradeSrc, /spare\(bx\) >= 36 && spare\(bx\) < 63 && countOf\(bot, 'ender_pearl'\) < Math\.min\(8, bx\.wantPearls\)/)
    assert.match(tradeSrc, /if \(pickSwings2 > 60\)/)
  })

  it('W53-3: upper treasure wins over a predicted entrance, a seen block and its neighbors remain eligible', async t => {
    const { sgTargets } = require('../src/bastion/sealed-gold/steps')
    const { sgMissing } = require('../src/bastion/sealed-gold/gold')
    const { veinYields } = require('../src/bastion/gold-evidence')
    const old = process.env.ND_BASTION_HYP_FOCUS
    process.env.ND_BASTION_HYP_FOCUS = '0'
    t.after(() => {
      if (old === undefined) delete process.env.ND_BASTION_HYP_FOCUS
      else process.env.ND_BASTION_HYP_FOCUS = old
    })
    const bot = { health: 20, game: { dimension: 'the_nether' }, inventory: { slots: [] },
      blockAt: () => assert.fail('hidden targets are not readable') }
    const st = {
      pred: new Map([
        ['0,55,0', { pos: { x: 0, y: 55, z: 0 }, piece: 'treasure/bases/centers/center_0' }],
        ['0,69,0', { pos: { x: 0, y: 69, z: 0 }, piece: 'treasure/entrance_0' }],
        ['0,86,0', { pos: { x: 0, y: 86, z: 0 }, piece: 'treasure/top_wall' }]
      ]), gold: new Map(), skip: new Map()
    }
    const sg = { session: { bot }, bot, st, S: { own: new Set(), honest: true } }
    const tk: any = {}
    await sgTargets(sg, tk)
    assert.deepEqual(tk.tg.map(t => t.k), ['0,86,0'])
    for (const x of [0, 1, 3]) st.gold.set(`${x},69,0`, { pos: { x, y: 69, z: 0 } })
    await sgTargets(sg, tk)
    const sizes = veinYields(tk.tg)
    assert.deepEqual([...sizes.entries()], [['0,69,0', 2], ['1,69,0', 2], ['3,69,0', 1]])
    assert.equal(st.pred.get('0,69,0').piece, 'видно')
    const target = tk.tg.find(t => t.k === '0,69,0')
    assert.equal(await sgMissing(sg, { t: target }), 'next')
    assert.ok(st.pred.has(target.k) && st.gold.has(target.k) && st.skip.has(target.k))
  })

  it('one search compares access cost per expected block and keeps a reachable alternative', async () => {
    const SL = require('../src/sealed')
    const { veinYields, miningObjective } = require('../src/bastion/gold-evidence')
    const targets = [-3, 5, 6, 7].map(x => ({ k: SL.key(x,40,0), pos: { x, y: 40, z: 0 }, confirmed: x === -3 }))
    for (const [probability, blocked, expected] of [[1, false, 4], [1/3, false, -2], [1, true, -2]] as const) {
      const amounts = veinYields(targets, () => probability)
      const cls = x => blocked && x === 2 ? SL.HARD : SL.SOLID
      const goals = targets.map(t => ({ g: SL.adjacentGoal(t.pos,cls), h: SL.manhattan(t.pos), yield: amounts.get(t.k) }))
      const route = await SL.plan({ cls, dig: () => 1, starts: [{ x: 0, y: 40, z: 0 }],
        box: { x0: -4, x1: 8, y0: 40, y1: 40, z0: 0, z1: 0 },
        goal: (x,y,z) => goals.some(q => q.g(x,y,z)), objective: miningObjective(goals) })
      assert.equal(route.ok, true)
      assert.equal(route.path.at(-1).to.x, expected)
      assert.equal(route.cost, route.path.length * 9, 'the physical cost stays independent of the reward')
    }
  })
})

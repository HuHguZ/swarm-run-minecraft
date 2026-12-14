'use strict'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import * as clock from '../src/game-clock'
import { escapeFire } from '../src/director/fire'
import { campaign } from './campaign-fixture'

// Wave 194 Nether behavioral tests (0 source-regex, LF, dist/-compatible):
// 1. W194-1: tryNetherPickRecovery chops 1 crimson_stem in crimson_forest WITHOUT gold armor when foes=0
//    and crafts 2x stone_pickaxe from carried cobblestone + crafting_table (w193-l3/s2@135m).
// 2. W194-2: tryNetherPickRecovery & replenishNetherSupply allow stem mining in nether_wastes with gold armor
//    when sit.foes>0 is only neutral Piglins (realHostiles=0), and still refuse when piglin_brute is near (w193-l25/s1@28m).
// 3. W194-3: returnFromNether crafts carried pickaxe recipe BEFORE bare-hand goToward, and goToward on high
//    Nether cliff (y=84, portal y=65, 0 picks) NEVER passes lethal descent:true (uses descent:false, maxFallHp:0, y>=82) (w193-l25/s1@73.2m).
// 4. W194-4: escapeFire in Nether ignores 1-block-tall head-blocked gaps, punches/extinguishes touching fire block
//    via bot.dig without touching held bread when boxed in (w193-l3/s1@103.2m).

describe('Wave 194 Nether: on-spot pickaxe craft, high-cliff descent guard & fire-block punch extinguish', () => {
  it('W194-1: returnFromNether in crimson_forest without gold armor (foes=0) chops 1 stem and crafts 2x stone_pickaxe via tryNetherPickRecovery (w193-l3 s2@135m)', async () => {
    const state: any = {
      health: 20,
      food: 8,
      dimension: 'the_nether',
      biome: 'crimson_forest',
      pos: { x: -43, y: 59, z: -160 },
      armor: {},
      inventory: {
        crafting_table: 1,
        stick: 1,
        birch_planks: 1,
        cobblestone: 70,
        cobbled_deepslate: 64
      },
      tactics: { threatLevel: 0 }
    }
    const calls: Array<{ method: string; params: any }> = []
    const c = campaign(state, { foes: 0, inLava: false, onFire: false, pickLeft: 0, fight: { order: [] } }, (method, params) => {
      calls.push({ method, params })
      if (method === 'goto') {
        return { rpcResult: { status: 'failed', code: 'NO_PATH', error: 'No path to the goal!', state, events: [] } }
      }
      if (method === 'mine' && /crimson_stem/.test(String(params.block || ''))) {
        state.inventory.crimson_stem = (state.inventory.crimson_stem || 0) + 1
        return { ok: true }
      }
      if (method === 'craft') {
        if (params.item === 'crimson_planks') {
          state.inventory.crimson_stem = 0
          state.inventory.crimson_planks = (state.inventory.crimson_planks || 0) + 4
        }
        if (params.item === 'stick') {
          state.inventory.crimson_planks = Math.max(0, (state.inventory.crimson_planks || 0) - 2)
          state.inventory.stick = (state.inventory.stick || 0) + 4
        }
        if (params.item === 'stone_pickaxe') {
          state.inventory.cobblestone -= 3
          state.inventory.stick -= 2
          state.inventory.stone_pickaxe = (state.inventory.stone_pickaxe || 0) + 1
        }
        return { ok: true }
      }
      if (method === 'nether_tunnel') {
        state.pos = { x: 9, y: 39, z: 0 }
        return { ok: true, segs: 2, moved: 170, dug: 200 }
      }
      if (method === 'portal' && params.mode === 'enter') {
        state.dimension = 'overworld'
        return { ok: true }
      }
      return {}
    })
    c.known.netherPortal = { x: 9, y: 39, z: 0 }
    c.hooks({ ensurePick: async () => false })

    const ok = await c.returnFromNether()
    assert.equal(ok, true, 'must recover stone_pickaxe in crimson_forest without gold armor when foes=0 and tunnel home')
    assert.ok((state.inventory.stone_pickaxe || 0) >= 2,
      `should craft 2 stone_pickaxes (>=262 swings) from 70 cobblestone + 4 sticks; got ${state.inventory.stone_pickaxe}`)
    assert.ok(calls.some(x => x.method === 'mine' && /crimson_stem/.test(String(x.params.block || ''))),
      'must mine nearby crimson_stem instead of hard-banning crimson_forest without gold')
  })

  it('W194-2: gold armor ignores neutral Piglins in sit.foes during replenishNetherSupply in nether_wastes, but still refuses near piglin_brute (w193-l25 s1@28m)', async () => {
    const state: any = {
      health: 20,
      food: 20,
      dimension: 'the_nether',
      biome: 'nether_wastes',
      pos: { x: -117, y: 91, z: -66 },
      armor: { feet: 'golden_boots' },
      inventory: { iron_ingot: 7, blackstone: 125, cobbled_deepslate: 48 },
      tactics: { threatLevel: 1 }
    }
    const calls: Array<{ method: string; params: any }> = []
    const sitObj: any = {
      foes: 2,
      inLava: false,
      onFire: false,
      pickLeft: 0,
      fight: { order: [{ name: 'piglin', dist: 8 }, { name: 'piglin', dist: 14 }] }
    }
    const c = campaign(state, sitObj, (method, params) => {
      calls.push({ method, params })
      if (method === 'mine' && params.block === 'crafting_table') return { rpcResult: { status: 'failed', code: 'FAILED', state, events: [] } }
      if (method === 'mine' && /crimson_stem/.test(String(params.block || ''))) {
        state.inventory.crimson_stem = (state.inventory.crimson_stem || 0) + 3
        return { ok: true }
      }
      if (method === 'craft') {
        if (params.item === 'crimson_planks') { state.inventory.crimson_stem = 0; state.inventory.crimson_planks = 12 }
        if (params.item === 'crafting_table') { state.inventory.crimson_planks -= 4; state.inventory.crafting_table = 1 }
        if (params.item === 'stick') { state.inventory.crimson_planks -= 2; state.inventory.stick = (state.inventory.stick || 0) + 4 }
        if (params.item === 'iron_pickaxe') {
          state.inventory.iron_ingot -= 3
          state.inventory.stick -= 2
          state.inventory.iron_pickaxe = (state.inventory.iron_pickaxe || 0) + 1
          sitObj.pickLeft = 250
        }
        if (params.item === 'stone_pickaxe') {
          state.inventory.blackstone -= 3
          state.inventory.stick -= 2
          state.inventory.stone_pickaxe = (state.inventory.stone_pickaxe || 0) + 1
          sitObj.pickLeft = (sitObj.pickLeft || 0) + 131
        }
        return { ok: true }
      }
      return {}
    })

    const res = await c.replenishNetherSupply()
    assert.equal(res.ready, true, 'neutral Piglins with golden_boots must NOT block stem recovery in nether_wastes')
    assert.ok((state.inventory.iron_pickaxe || 0) >= 1, 'must craft iron_pickaxe from iron_ingotx7 + mined stems')

    // Control: real hostile piglin_brute within 12 bl. MUST still refuse stem mining!
    state.inventory = { iron_ingot: 7, blackstone: 125 }
    sitObj.pickLeft = 0
    sitObj.fight.order = [{ name: 'piglin_brute', dist: 12 }]
    const stemMineBefore = calls.filter(x => x.method === 'mine' && /crimson_stem/.test(String(x.params.block || ''))).length
    const resBrute = await c.replenishNetherSupply()
    assert.equal(resBrute.ready, false, 'must refuse stem mining when real hostile piglin_brute is within 20 bl.')
    const stemMineAfter = calls.filter(x => x.method === 'mine' && /crimson_stem/.test(String(x.params.block || ''))).length
    assert.equal(stemMineAfter, stemMineBefore, 'must not call stem mine near piglin_brute')
  })

  it('W194-3: returnFromNether crafts carried pickaxe before goToward, and high-cliff goToward (y=84, 0 picks) forbids descent:true (w193-l25 s1@73.2m)', async () => {
    // Subcase A: carried recipe ready -> crafts stone_pickaxe BEFORE bare-hand goToward
    const sCarry: any = {
      health: 20,
      food: 18,
      dimension: 'the_nether',
      pos: { x: -80, y: 84, z: -94 },
      armor: { feet: 'golden_boots' },
      inventory: { crafting_table: 1, cobblestone: 12, crimson_planks: 4, flint_and_steel: 1 },
      tactics: { threatLevel: 0 }
    }
    const orderA: string[] = []
    const cA = campaign(sCarry, { foes: 0, inLava: false, onFire: false }, (method, params) => {
      orderA.push(`${method}:${params?.item || params?.mode || ''}`)
      if (method === 'craft') {
        if (params.item === 'stick') { sCarry.inventory.crimson_planks -= 2; sCarry.inventory.stick = (sCarry.inventory.stick || 0) + 4 }
        if (params.item === 'stone_pickaxe') { sCarry.inventory.cobblestone -= 3; sCarry.inventory.stick -= 2; sCarry.inventory.stone_pickaxe = (sCarry.inventory.stone_pickaxe || 0) + 1 }
        return { ok: true }
      }
      if (method === 'goto') { sCarry.pos = { x: -35, y: 65, z: -55 }; return { ok: true } }
      if (method === 'portal' && params.mode === 'enter') { sCarry.dimension = 'overworld'; return { ok: true } }
      return {}
    })
    cA.known.netherPortal = { x: -35, y: 65, z: -55 }
    await cA.returnFromNether()
    const firstCraftIdx = orderA.findIndex(s => s === 'craft:stone_pickaxe')
    const firstGotoIdx = orderA.findIndex(s => s.startsWith('goto:'))
    assert.ok(firstCraftIdx >= 0 && (firstGotoIdx === -1 || firstCraftIdx < firstGotoIdx),
      `carried pickaxe recipe must craft BEFORE bare-hand goto; order=${JSON.stringify(orderA)}`)

    // Subcase B: 0 wood, 0 picks on y=84 cliff (portal y=65) -> NEVER passes descent:true or deep y=65!
    const sCliff: any = {
      health: 20,
      food: 19,
      dimension: 'the_nether',
      pos: { x: -80, y: 84, z: -94 },
      armor: { feet: 'golden_boots' },
      inventory: { blackstone: 58, soul_sand: 55, ender_pearl: 4, iron_ingot: 7 },
      tactics: { threatLevel: 0 }
    }
    const gotoCalls: any[] = []
    const cB = campaign(sCliff, { foes: 0, inLava: false, onFire: false }, (method, params) => {
      if (method === 'goto') {
        gotoCalls.push(params)
        return { rpcResult: { status: 'failed', code: 'NO_PATH', error: 'No path to the goal!', state: sCliff, events: [] } }
      }
      return {}
    })
    cB.hooks({ ensurePick: async () => false })
    await cB.goToward({ x: -35, y: 65, z: -55 }, 4, 1, null, { home: true })
    assert.ok(gotoCalls.length >= 2, 'must attempt walk legs')
    assert.equal(gotoCalls.some(p => p.descent === true), false,
      `MUST NEVER pass descent:true on y=84 Nether cliff without pickaxe; calls=${JSON.stringify(gotoCalls)}`)
    // W202 made ALL Nether goto legs pass maxFallHp:0 (timeoutSeconds:45); scaffold fallback calls use timeoutSeconds:30!
    const scaffoldCalls = gotoCalls.filter(p => !p.walkOnly && p.maxFallHp === 0 && p.timeoutSeconds === 30)
    assert.ok(scaffoldCalls.length >= 1, `must use safe maxFallHp:0 scaffold fallback; calls=${JSON.stringify(gotoCalls)}`)
    assert.ok(scaffoldCalls.every(p => p.descent === false && (p.y == null || p.y >= 82)),
      `cliff scaffold fallback must stay within 2 bl. of y=84; calls=${JSON.stringify(scaffoldCalls)}`)
  })

  it('W194-4: escapeFire in Nether skips head-blocked 1-tall gaps and punches touching fire block without swapping bread (w193-l3 s1@103.2m)', async () => {
    const timer = clock.activate(new clock.GameClock({ manual: true, epoch: 0 }))
    try {
      // Case A: completely boxed in at (13,82,23) standing in a fire block — no walkable exit at all,
      // but bot holds bread and can punch/extinguish the fire block in 0 ticks without swapping item!
      const bot: any = new EventEmitter()
      let fireLit = true
      let equippedCount = 0
      let dugCount = 0
      bot.entity = { id: 1, position: new Vec3(13.5, 82, 23.5), yaw: 0, pitch: 0, onGround: true }
      bot.game = { dimension: 'the_nether' }
      bot.heldItem = { name: 'bread', count: 2 }
      bot.inventory = { items: () => [bot.heldItem] }
      bot.equip = async () => { equippedCount++ }
      bot.lookAt = async () => {}
      bot.setControlState = () => {}
      bot.clearControlStates = () => {}
      bot.blockAt = (p: any) => {
        const q = p.floored()
        const own = q.x === 13 && q.z === 23
        if (q.y < 82) return { name: 'netherrack', boundingBox: 'block', position: q }
        if (own && q.y === 82) return { name: fireLit ? 'fire' : 'air', boundingBox: 'empty', position: q }
        if (own && q.y === 83) return { name: 'air', boundingBox: 'empty', position: q }
        // Surrounded by walls on all 4 sides (with a 1-block-tall gap at y=82 on +X that has a solid wall at y=83!)
        if (q.x === 14 && q.z === 23 && q.y === 82) return { name: 'air', boundingBox: 'empty', position: q }
        return { name: 'netherrack', boundingBox: 'block', position: q }
      }
      bot.dig = async (b: any) => {
        if (b?.name === 'fire' && b.position?.x === 13 && b.position?.y === 82 && b.position?.z === 23) {
          fireLit = false
          dugCount++
        }
      }

      const done = escapeFire({ bot }, { aborted: false, onAbort: [] })
      for (let n = 0; n < 40; n++) { timer.advanceTicks(1); await new Promise(resolve => setImmediate(resolve)) }
      const res = await done
      assert.equal(res.status, 'done', `boxed fire in Nether MUST succeed by punching fire; got ${JSON.stringify(res)}`)
      assert.equal(res.detail.escaped, true)
      assert.equal(res.detail.plan, 'punch-fire')
      assert.equal(dugCount, 1, 'must dig/punch the touching fire block')
      assert.equal(equippedCount, 0, 'MUST NOT call bot.equip (never swap away held bread/shield!)')
      assert.equal(bot.heldItem.name, 'bread')
    } finally {
      timer.dispose()
      clock.activate(null)
    }
  })
})

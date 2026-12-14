'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import * as vm from 'node:vm'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import '../src/speedrun-defaults'
import { cjsContext } from './cjs-context'
import { declSource } from './source-fixture'
import {
  replenishNetherTools,
  type NetherSupplyPort,
  type NetherSupplyState
} from '../src/campaign/nether-supply'

const mcData = (require('minecraft-data') as typeof import('minecraft-data'))('1.21.11')

test('W172-1: replenishNetherTools instantly crafts 3+ stone_pickaxes (>=390 swings) from carried cobble + OW wood reserve with 0 explore/mine', async () => {
  const state: NetherSupplyState = {
    dimension: 'the_nether',
    health: 20,
    inventory: { oak_log: 4, cobblestone: 150, cobbled_deepslate: 112, crafting_table: 1, iron_pickaxe: 1 },
    pickSwings: 9,
    pos: { x: 10, y: 64, z: 10 }
  }
  const actCalls: string[] = []
  const crafted: string[] = []
  let now = 100000
  const port: NetherSupplyPort = {
    observe: async () => state,
    now: () => now,
    interrupted: () => false,
    log () {},
    async act (method) {
      actCalls.push(method)
      now += 1000
      return { status: 'done' }
    },
    async craft (item, count) {
      crafted.push(`${item}:${count}`)
      if (item === 'oak_planks') {
        const logs = Math.ceil(count / 4)
        if ((state.inventory.oak_log || 0) < logs) return false
        state.inventory.oak_log -= logs
        state.inventory.oak_planks = (state.inventory.oak_planks || 0) + logs * 4
        return true
      }
      if (item === 'stick') {
        if ((state.inventory.oak_planks || 0) < 2) return false
        state.inventory.oak_planks -= 2
        state.inventory.stick = (state.inventory.stick || 0) + 4
        return true
      }
      if (item === 'stone_pickaxe') {
        if ((state.inventory.cobblestone || 0) < 3 || (state.inventory.stick || 0) < 2) return false
        state.inventory.cobblestone -= 3
        state.inventory.stick -= 2
        state.inventory.stone_pickaxe = (state.inventory.stone_pickaxe || 0) + 1
        state.pickSwings += mcData.itemsByName.stone_pickaxe.maxDurability
        return true
      }
      return false
    }
  }

  const res = await replenishNetherTools(port)
  assert.equal(res.ready, true)
  assert.equal(actCalls.length, 0, `must craft directly from carried stone+wood with 0 explore/mine, got ${JSON.stringify(actCalls)}`)
  assert.ok((state.inventory.stone_pickaxe || 0) >= 3, `expected >=3 stone_pickaxes crafted on the spot, got ${state.inventory.stone_pickaxe}`)
  assert.ok(state.pickSwings >= 390, `expected >=390 pickSwings ready for full Nether run, got ${state.pickSwings}`)
})

test('W172-2a: coverHere extinguishes fire at feet and refuses to burrow while burning at critical HP<=8 without FR (w171-l25 s1@7.5m)', async () => {
  const src = declSource(require.resolve('../src/nether-cover'), 'coverHere')
  const dugBlocks: string[] = []
  let descendCalls = 0
  let sealCalls = 0
  const makeBot = (effects: Record<number, any>, health: number) => ({
    health,
    registry: { effectsByName: { fire_resistance: { id: 12 } } },
    entity: { position: new Vec3(-45.5, 83, -35.5), onGround: true, isOnFire: true, metadata: [1], effects },
    blockAt: (p: any) => (p.x === -46 && p.y === 83 && p.z === -36 ? { name: 'fire', boundingBox: 'empty', position: p } : { name: 'netherrack', boundingBox: 'block', position: p }),
    dig: async (b: any) => { dugBlocks.push(b.name) }
  })
  const makeCtx = () => cjsContext({
    gameClock: { now: () => 100000 },
    feetCell: (b: any) => b.entity.position.floored(),
    lavaBelow: () => false,
    onNarrowLedge: () => false,
    around: () => ({ open: [], wet: [] }),
    bodyOf: (f: any) => [f, f.offset(0, 1, 0)],
    descend: async () => { descendCalls++; return 0 },
    digDownInPlace: async () => 0,
    seal: async () => { sealCalls++; return 0 },
    D: { seen: () => ({ name: 'netherrack', boundingBox: 'block' }) },
    airish: () => false,
    LIQUID: /lava|water/,
    xyz: (p: any) => p,
    require: (id: string) => id.includes('lava-escape') ? { inLava: () => false } : {}
  })

  // Without FR at hp=5 burning: punches fire at feet AND returns ok:false without sealing/digging
  const coverHereA = vm.runInNewContext(`${src}; coverHere`, makeCtx())
  const botNoFr = makeBot({}, 5)
  const r1 = await coverHereA({ bot: botNoFr }, { aborted: false })
  assert.deepEqual(dugBlocks, ['fire'], 'must extinguish fire block at feet immediately')
  assert.equal(r1.ok, false)
  assert.equal(r1.sealed, false)
  assert.equal(descendCalls, 0)
  assert.equal(sealCalls, 0)

  // With FR active at hp=5: allowed to seal normally
  const coverHereB = vm.runInNewContext(`${src}; coverHere`, makeCtx())
  const botWithFr = makeBot({ 12: { id: 12, amplifier: 0 } }, 5)
  const r2 = await coverHereB({ bot: botWithFr }, { aborted: false })
  assert.equal(r2.ok, true)
  assert.ok(sealCalls >= 1, 'with active FR, coverHere must still seal cover normally')
})

test('W172-2b: onNarrowLedge detects single-side >=4-block cliff chasm so coverHere never digs/steps down into lava sea (w171-l25 s2@1.2m)', () => {
  const src = declSource(require.resolve('../src/nether-cover'), 'onNarrowLedge')
  const solid = { name: 'netherrack', boundingBox: 'block' }
  const air = { name: 'air', boundingBox: 'empty' }
  const F = new Vec3(30, 60, 8)
  const ctx = cjsContext({
    LIQUID: /lava|water/,
    BAD_FLOOR: /gravel|sand/,
    airish: (b: any) => !!b && b.boundingBox === 'empty',
    D: {
      seen: (_b: any, p: any) => {
        // Only ONE cardinal side (+X at x=31) drops 4+ blocks into Nether chasm; other 3 sides are solid!
        if (p.x === 31 && p.z === 8 && p.y <= 59 && p.y >= 56) return air
        return solid
      }
    }
  })
  const onNarrowLedge = vm.runInNewContext(`${src}; onNarrowLedge`, ctx)
  assert.equal(onNarrowLedge({}, F), true, 'single-side >=4-block cliff drop must be flagged as narrow ledge to forbid ne_burrow descent')

  // Safe flat ground with a shallow 2-block step on one side only -> still false (allowed to descend safely)
  ctx.D.seen = (_b: any, p: any) => {
    if (p.x === 31 && p.z === 8 && (p.y === 59 || p.y === 58)) return air
    return solid
  }
  assert.equal(onNarrowLedge({}, F), false, 'shallow 2-block step on one side must not falsely trigger narrow ledge')
})

test('W172-3: fedForBlazes skips open eatTo(18) at hp>=18/food>=16 or under melee foes to prevent Wither Skeleton kills (w171-l25 s3@9.1m)', async () => {
  const src = declSource(require.resolve('../campaign/nether-trip'), 'fedForBlazes')
  let eatCalls = 0
  const st: any = { health: 20, food: 17 }
  const sitObj: any = { foes: 0 }
  const ctx = cjsContext({
    state: st,
    sit: sitObj,
    fireResReady: () => false,
    eatTo: async () => { eatCalls++; return true }
  })
  const fedForBlazes = vm.runInNewContext(`${src}; fedForBlazes`, ctx)

  // Exact w171-l25 s3@9.1m: hp=20, food=17 right after killing a blaze -> must NOT drop shield to eat in the open!
  assert.equal(await fedForBlazes(), true)
  assert.equal(eatCalls, 0, 'must NOT call open eatTo(18) at hp=20, food=17')

  // Under hostile foe (Wither Skeleton) with hp=16, food=15 -> must NOT eat in the open!
  st.health = 16; st.food = 15; sitObj.foes = 1
  assert.equal(await fedForBlazes(), true)
  assert.equal(eatCalls, 0, 'must NOT call open eatTo(18) with active foes at hp=16, food=15')

  // Calm and genuinely hungry (hp=14, food=10, foes=0) -> eats normally!
  st.health = 14; st.food = 10; sitObj.foes = 0
  assert.equal(await fedForBlazes(), true)
  assert.equal(eatCalls, 1, 'calm hungry bot at food=10 must still eat before blaze fight')
})

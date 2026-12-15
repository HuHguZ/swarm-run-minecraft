'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import * as vm from 'node:vm'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import { cjsContext } from './cjs-context'
import { declSource } from './source-fixture'
import { replenishNetherTools, resetFailedWoodTargets, resetFailedMaterialExplores } from '../src/campaign/nether-supply'

test('W207-1: replenishNetherTools crafts sticks+stone_pickaxe immediately with oak_planksx3 + stickx1 + crafting_table + pickSwings=15 without stem hunt (w206-l3/s4)', async () => {
  resetFailedWoodTargets()
  resetFailedMaterialExplores()
  // Case A: oak_planks=3, stick=1, crafting_table=1, iron_pickaxe=1 (15 swings), stone=0 -> must NOT hunt stems; crafts stickx4, mines blackstone, crafts stone_pickaxe!
  const invA: Record<string, number> = { oak_planks: 3, stick: 1, crafting_table: 1, iron_pickaxe: 1 }
  let swingsA = 15
  const actsA: Array<{ method: string; params: any }> = []
  const craftsA: string[] = []
  const resA = await replenishNetherTools({
    observe: async () => ({ dimension: 'the_nether', health: 20, inventory: { ...invA }, pickSwings: swingsA, pos: { x: 100, y: 54, z: 49 } }),
    act: async (method, params) => {
      actsA.push({ method, params })
      if (method === 'mine' && /blackstone/.test(String(params.block || ''))) {
        invA.blackstone = (invA.blackstone || 0) + 6
      }
      return { status: 'done' }
    },
    craft: async (item, count) => {
      craftsA.push(`${item}x${count}`)
      if (item === 'stick' && (invA.oak_planks || 0) >= 2) { invA.oak_planks -= 2; invA.stick = (invA.stick || 0) + 4; return true }
      if (item === 'stone_pickaxe' && (invA.stick || 0) >= 2 && (invA.blackstone || 0) >= 3) {
        invA.stick -= 2; invA.blackstone -= 3; invA.stone_pickaxe = (invA.stone_pickaxe || 0) + 1; swingsA += 131; return true
      }
      return false
    },
    now: () => 1000,
    interrupted: () => false,
    log () {}
  })
  assert.equal(resA.ready, true, `must finish ready with 2x stone_pickaxe from oak_planksx3+stickx1, got ${JSON.stringify(resA)}`)
  assert.equal(actsA.some(a => /stem/.test(String(a.params?.block || ''))), false, `must NOT hunt crimson_stem when oak_planksx3+crafting_table already crafts 2 stone_pickaxes; acts=${JSON.stringify(actsA)}`)
  assert.ok(craftsA.includes('stickx4'), `must craft stickx4 from 2 oak_planks; crafts=${JSON.stringify(craftsA)}`)
  assert.ok(craftsA.some(c => c.startsWith('stone_pickaxe')), `must craft stone_pickaxe; crafts=${JSON.stringify(craftsA)}`)

  // Case B: stemUnsafe fallback after minePickHead() crafts stickx4 BEFORE stone_pickaxe when stick=1 & oak_planks=2!
  const invB: Record<string, number> = { oak_planks: 2, stick: 1, crafting_table: 1, iron_pickaxe: 1 }
  let swingsB = 50
  const craftsB: string[] = []
  await replenishNetherTools({
    observe: async () => ({ dimension: 'the_nether', health: 20, inventory: { ...invB }, pickSwings: swingsB, pos: { x: 100, y: 54, z: 49 } }),
    act: async (method, params) => {
      if (method === 'mine' && /stem/.test(String(params.block || ''))) return { code: 'UNSAFE', error: 'рубка стеблей небезопасна' }
      if (method === 'mine' && /blackstone/.test(String(params.block || ''))) { invB.blackstone = 3; return { status: 'done' } }
      return { status: 'done' }
    },
    craft: async (item, count) => {
      craftsB.push(`${item}x${count}`)
      if (item === 'stick' && (invB.oak_planks || 0) >= 2) { invB.oak_planks -= 2; invB.stick = (invB.stick || 0) + 4; return true }
      if (item === 'stone_pickaxe' && (invB.stick || 0) >= 2 && (invB.blackstone || 0) >= 3) {
        invB.stick -= 2; invB.blackstone -= 3; invB.stone_pickaxe = 1; swingsB += 131; return true
      }
      return false
    },
    now: () => 1000,
    interrupted: () => false,
    log () {}
  })
  assert.ok(craftsB.indexOf('stickx4') >= 0 && craftsB.indexOf('stone_pickaxex1') > craftsB.indexOf('stickx4'),
    `stemUnsafe fallback must craft stickx4 BEFORE stone_pickaxe; crafts=${JSON.stringify(craftsB)}`)
})

test('W207-2: bastion sealedSurvey skips 2 redundant inner closedBore retries on cave mouth ("устье в пещеру") and trims probe budget to 30s (w206-l25/s2)', async () => {
  const loopPath = require.resolve('../src/bastion/run-loop')
  const surveySrc = declSource(loopPath, 'sealedSurvey')
  const boreCalls: Array<{ deadline: number; descendFirst?: number }> = []
  const nowMs = 10_000
  const bot: any = {
    health: 20,
    entity: { position: new Vec3(13, 63, 62) },
    inventory: { items: () => [{ name: 'stone_pickaxe', count: 2 }] }
  }
  const st: any = {
    probes: 0,
    zeroProbes: 1,
    bricks: new Set(['14,63,70']),
    gold: new Set(),
    pred: new Map(),
    chestSeen: new Map(),
    looted: new Set()
  }
  const ctx = cjsContext({
    bx: {
      session: { bot, mcData: {} },
      ctl: { aborted: false },
      st,
      bot,
      center: { x: 14, y: 79, z: 91 },
      deadline: nowMs + 500_000
    },
    gameClock: { now: () => nowMs },
    bruteDefense: async () => false,
    mobs: () => [],
    seesMob: () => false,
    goldWorn: () => true,
    survey () {},
    bastionChestPieAim: () => null,
    probeTarget: () => ({ x: 14, z: 91 }),
    predictGoldAsync: async () => ({ start: { all: [] } }),
    rememberStarts () {},
    log () {},
    require: (id: string) => {
      if (id.endsWith('tunnel')) return { lowUses: () => 131, lowPicks: () => 2, highPickUses: () => 250, pickBudget: () => ({ craftable: 0 }) }
      if (id.endsWith('nether-cover')) {
        return {
          blind: () => true,
          closedBore: async (_s: any, _c: any, _aim: any, opts: any) => {
            boreCalls.push({ deadline: opts.deadline, descendFirst: opts.descendFirst })
            return { ok: false, moved: 0, down: 0, why: 'устье в пещеру (проёмов 4)', at: { x: 13, y: 63, z: 62 } }
          }
        }
      }
      return {}
    }
  })
  const sealedSurvey = vm.runInNewContext(`${surveySrc}\nsealedSurvey`, ctx)
  await sealedSurvey(ctx.bx)
  assert.equal(boreCalls.length, 1, `must NOT run 2 redundant closedBore retries on cave mouth; got ${boreCalls.length} calls`)
  assert.ok(boreCalls[0].deadline <= nowMs + 30_000, `probe deadline with zeroProbes>=1 must be <=30s, got ${boreCalls[0].deadline - nowMs}ms`)
})

test('W207-3: rodsLeave honors melee boxed exit and runs fortify.boxIn (+ boxSpot shift on unclosable) at hp<=12 BEFORE digInNear & smartFlee (w206-l25/s3)', async () => {
  const stagesPath = require.resolve('../src/blaze/farm-rods/stages')
  const finishSrc = declSource(stagesPath, 'rodsLeave')
  const pos = new Vec3(79, 76, 17)
  const order: string[] = []
  let boxTries = 0
  const ctx: any = cjsContext({
    fr: {
      bot: { health: 12, entity: { position: pos }, inventory: { items: () => [] } },
      ctl: { aborted: false },
      session: { journal: { state: { places: {} } } },
      p: { homeRods: 6 },
      want: 1,
      here: 'the_nether',
      spawner: new Vec3(80, 76, 20),
      dead: new Set(),
      bail: true,
      held: { bail: true } as any,
      dugIn: null,
      deadline: 500_000,
      phase: ''
    },
    gameClock: { now: () => 1000 },
    worlds: { worldOfRecord: () => 'the_nether', portalKey: () => 'портал (ад)' },
    xyz: (p: any) => ({ x: p.x, y: p.y, z: p.z }),
    log () {},
    hasEffect: () => false,
    drinkFireResistance: async () => '',
    liveBlazes: () => [{ position: new Vec3(82, 77, 17) }],
    seesMe: () => true,
    watchers: () => 9,
    digInNear: async () => { order.push('digInNear'); return { ok: false } },
    walkNear: async (_b: any, _c: any, spot: any) => { order.push('walkNear'); pos.set(spot.x, spot.y, spot.z); return { ok: true } },
    collectRods: async () => {},
    survival: { safeGround: () => false, disengage: async () => {} },
    require: (id: string) => {
      if (id.endsWith('fortify')) {
        return {
          boxIn: async () => {
            boxTries++
            order.push(`boxIn#${boxTries}`)
            if (boxTries === 1) return { sealed: false, unclosable: true, placed: 0 }
            return { sealed: true, unclosable: false, placed: 5, cell: pos.floored() }
          },
          enclosure: () => ({ sealed: true })
        }
      }
      if (id.endsWith('bunker')) return { boxSpot: () => new Vec3(78, 76, 17) }
      if (id.endsWith('flee')) return { smartFlee: async () => { order.push('smartFlee'); return { ok: false } } }
      if (id.endsWith('wall')) return { placeBlazeScreen: async () => {} }
      if (id.endsWith('items')) return { countOf: () => 0 }
      if (id.endsWith('targets')) return { droppedRods: () => 0 }
      return {}
    }
  })
  const rodsLeave = vm.runInNewContext(`${finishSrc}\nrodsLeave`, ctx)
  await rodsLeave(ctx.fr)
  assert.deepEqual(order, ['boxIn#1', 'walkNear', 'boxIn#2'],
    `at hp=12 without FR under 9 blazes, must shift via boxSpot and seal boxIn BEFORE digInNear/smartFlee; got ${JSON.stringify(order)}`)
  assert.equal(ctx.fr.dugIn?.ok, true, 'must record sealed boxIn in fr.dugIn')

  // Part B: when meleeCamp already boxed (fr.held.boxed=true), rodsLeave skips boxIn, digInNear, and smartFlee completely!
  order.length = 0
  ctx.fr.dugIn = null
  ctx.fr.held = { bail: true, boxed: true }
  await rodsLeave(ctx.fr)
  assert.deepEqual(order, [], `when meleeCamp already boxed, rodsLeave must skip digInNear/smartFlee; got ${JSON.stringify(order)}`)
  assert.equal(ctx.fr.dugIn?.sealed, true, 'must preserve sealed dugIn from meleeCamp box')
})

'use strict'
// Проверяем результат настоящего арбитра. Исполнители задают геометрию, арбитр сравнивает цену.
import test = require('node:test')
import assert = require('node:assert/strict')
import type { CellSample, NavWorldView } from '../src/nav/types'
import { findFlatBoxSpot, findTouchingFireBlocks, remainingMealMs } from '../src/tactics/rescue-primitives'
import { TacticalArbiter } from '../src/tactics/arbiter'
import { HandLock, HAND_PRIORITY } from '../src/tactics/hand-lock'
import type { TacticalState } from '../src/tactics/state'

function makeWorld (cells: Record<string, string>, fallback = 'air'): NavWorldView {
  return {
    blockAt (x: number, y: number, z: number): CellSample | null {
      const k = `${x},${y},${z}`
      if (Object.prototype.hasOwnProperty.call(cells, k)) {
        const name = cells[k]
        return name === '__unloaded__' ? null : { name }
      }
      return fallback === '__unloaded__' ? null : { name: fallback }
    }
  }
}

function observed(overrides: Partial<TacticalState> = {}): TacticalState {
  return {
    at: 100, health: 9, food: 12, armor: 0, weapon: false, shield: false,
    enemies: [{ id: 1, kind: 'zombie', distance: 2, threatening: true, player: false, hit: 3,
      attack: { everyMs: 1000, range: 0, chaseBps: 2.3 } }],
    incomingProjectiles: 0, burning: false, lava: false, fireResistance: false, explosion: false,
    dangerousFall: false, emergencyController: false, inWater: false, cover: false, portal: false,
    escapeRoute: true, blocks: 12, water: false, edible: true, canFight: false, contact: true,
    shelter: null, protectedEncounter: false, ...overrides
  }
}

test('RESCUE-1: findTouchingFireBlocks scans 3x2x3 including dy=-1 and ±0.35 hitbox corners nearest-first', () => {
  const world = makeWorld({
    '10,63,10': 'fire',      // directly below feet (dy=-1)
    '11,64,10': 'soul_fire', // adjacent x+1
    '9,65,9': 'fire',        // diagonal corner head level
    '13,64,10': 'fire'       // out of 3x2x3 reach (dx=+3)
  })
  const hits = findTouchingFireBlocks(world, { x: 10.5, y: 64, z: 10.5 })
  assert.equal(hits.length, 3, 'must find all 3 touching fire blocks and exclude dx=+3')
  assert.deepEqual(hits[0], { x: 10, y: 63, z: 10 }, 'nearest fire block directly under feet (dy=-1) must be first')
  assert.equal(hits.some(h => h.x === 11 && h.y === 64 && h.z === 10), true, 'must include adjacent soul_fire')
})

test('RESCUE-2: findFlatBoxSpot rejects stairs/slabs/fences and lava-adjacent cells, finding nearest safe flat tile', () => {
  const world = makeWorld({
    '0,63,0': 'nether_brick_stairs', // standing on stairs -> NOT flat!
    '1,63,0': 'nether_bricks',       // flat, but lava right next to it at (2,64,0)!
    '2,64,0': 'lava',
    '-1,63,0': 'nether_brick_fence', // fence -> NOT flat!
    '0,63,2': 'nether_bricks'        // clean flat tile 2 bl away!
  })
  const spot = findFlatBoxSpot(world, { x: 0, y: 64, z: 0 }, 3)
  assert.deepEqual(spot, { x: 0, y: 64, z: 2 }, 'must step off stairs and lava-adjacent tile to clean flat brick (0,64,2)')
})

test('Доедание сравнивается только с доступным спасением и уступает аварии', () => {
  const hand = new HandLock()
  const meal = hand.claim('eat', 'consume', HAND_PRIORITY.CONSUME, 4000, 100)!
  const decide = (state: TacticalState) => new TacticalArbiter().decide(state, remainingMealMs(state.at, meal))
  const danger = observed({ health: 5 })
  // Через 125 мс зомби окажется у тела. За полный приём пищи он ударит дважды, за остаток — один раз.
  assert.equal(decide(danger).continueMeal, undefined)
  assert.equal(decide({ ...danger, at: 1100 }).continueMeal, true)
  assert.equal(decide({ ...danger, escapeRoute: false }).continueMeal, true)
  for (const hazard of [{ inWater: true, criticalAir: true }, { lava: true }, { explosion: true }]) {
    const decision = decide({ ...danger, at: 1650, ...hazard })
    assert.equal(decision.level, 4)
    assert.ok(decision.selected)
    assert.ok(!decision.continueMeal)
  }
})

test('Одинаковый исполнитель имеет одну цену. При потере выхода арбитр не предлагает воображаемый маршрут', () => {
  const state = observed({ health: 6, enemies: [{ id: 2, kind: 'skeleton', distance: 2, hit: 4, threatening: true, player: false,
    attack: { everyMs: 2000, range: 15, chaseBps: 2.7 } }],
    shelter: 'BlockOff', shelterMs: 1200, buildCostHp: 4 })
  const choose = (s: TacticalState) => new TacticalArbiter().decide(s)
  const { candidates } = choose(state)
  const get = (id: string) => candidates.find(c => c.id === id)?.exposure
  assert.deepEqual(get('Flee'), get('CreateDistance'))
  assert.equal(get('Flee')?.lossHp, 8)
  assert.equal(get('BlockOff')?.lossHp, 4)
  assert.equal(choose(state).selected?.id, 'BlockOff')
  const trapped = choose({ ...state, escapeRoute: false })
  assert.ok(trapped.candidates.every(c => c.id !== 'Flee' && c.id !== 'CreateDistance'))
  assert.equal(trapped.selected?.id, 'BlockOff')
})

test('Начатая защита оплачивает остаток до готовности, соперник за стеной не прерывает лечение', () => {
  const arbiter = new TacticalArbiter()
  const state = observed({ health: 18, shelter: 'BlockOff', shelterMs: 1500, buildCostHp: 6 })
  const start = arbiter.decide(state)
  assert.equal(start.selected?.id, 'BlockOff')
  assert.equal(start.selected?.exposure?.lossHp, 6)
  const next = arbiter.decide({ ...state, at: 1300, health: 15 })
  assert.equal(next.change, false)
  assert.equal(next.selected?.exposure?.ms, 300)
  assert.equal(next.selected?.exposure?.lossHp, 3)
  // При той же ожидаемой потере здоровья одна эскалация не должна
  // отбрасывать уже сделанную работу ради более долгого манёвра.
  const wall = observed({ health: 12, shelter: 'BlockOff', shelterMs: 1000, buildCostHp: 2,
    enemies: [{ id: 2, kind: 'skeleton', distance: 6, hit: 2, threatening: true, player: false }] })
  const running = new TacticalArbiter()
  assert.equal(running.decide(wall).selected?.id, 'BlockOff')
  const hurt = running.decide({ ...wall, at: 600, health: 5 })
  const alternative = hurt.candidates.find(c => c.id === 'Flee')!.exposure!
  assert.equal(hurt.selected?.exposure?.lossHp, alternative.lossHp)
  assert.ok(hurt.selected!.exposure!.ms < alternative.ms)
  assert.equal(hurt.change, false)
  const healed = new TacticalArbiter().decide(observed({ cover: true }))
  assert.equal(healed.selected?.id, 'Heal')
  assert.equal(healed.selected?.exposure?.lossHp, 0)
  assert.equal(healed.selected?.exposure?.ms, 1600)
})

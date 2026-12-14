'use strict'
// W140 (P3): граф спидрана — когда портал готов и безопасно, EnterNether важнее FindFood.
// Голод — цена (риск), а не жёсткий ворот: путь через FindFood платит двойную цену (еда + всё равно EnterNether).
// Ночь остаётся риск-оценённой (FindFood first), как закреплено W123/W129.
import test from 'node:test'
import assert from 'node:assert/strict'
import '../src/speedrun-defaults'
import { speedrunRegistry } from '../src/core/speedrun'
import { plan } from '../src/core/strategy'
import { emptyWorld, fact, type WorldState } from '../src/core/world-state'

const registry = speedrunRegistry({ eyes: 12 })
const goal = (s: WorldState) => s.dimension === 'the_nether'

function portalReadyState(night: boolean): WorldState {
  const s = emptyWorld()
  s.position = { x: 73, y: 63, z: -36 }
  s.health = 20
  s.hunger = 12
  s.resources = { stone_tool: 3, iron_pick: 1, food: 0, blocks: 42 }
  s.facts = {
    portal: fact(true, 'observed', 0),
    portal_position: fact(s.position, 'observed', 0),
    nether_ready: fact(true, 'observed', 0),
  }
  if (night) s.facts.night = fact(true, 'observed', 0)
  return s
}

test('W140 P3: day + portal ready + safe + hungry → EnterNether first (food is a price, not a gate)', () => {
  const s = portalReadyState(false)
  assert.ok(registry.get('EnterNether')!.preconditions(s), 'portal must be enterable')
  const p = plan(registry, s, goal)
  assert.equal(p.steps[0]?.id, 'EnterNether', `day portal-ready must enter, got ${JSON.stringify(p.steps.map(x => x.id))}`)
})

test('W140 P3: night + portal ready → FindFood still first (night entry stays risk-priced, W123 unchanged)', () => {
  const s = portalReadyState(true)
  const p = plan(registry, s, goal)
  assert.equal(p.steps[0]?.id, 'FindFood', `night must keep food-first, got ${JSON.stringify(p.steps.map(x => x.id))}`)
  assert.equal(plan(registry, (() => { const c = { ...s }; c.resources = { ...s.resources, food: 8 }; return c })(), goal).steps[0]?.id, 'EnterNether')
})

test('W140 P3: wounded (hp < 12) at day portal keeps food-first (surcharge only for hp >= 12)', () => {
  const s = portalReadyState(false)
  s.health = 8
  const p = plan(registry, s, goal)
  assert.notEqual(p.steps[0]?.id, 'EnterNether', `wounded bot must not rush a hungry entry, got ${JSON.stringify(p.steps.map(x => x.id))}`)
})

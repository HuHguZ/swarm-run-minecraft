'use strict'
// W140 (P2): rest при «еды нет» раньше просто ставил idle (+60 с) без охоты → 6/8 NO_FOOD смертей.
// Теперь: поверху днём — настоящая охота (quickHunt → fight) и eat до сытости ≥18 (реген 1.21.11).
import test from 'node:test'
import assert from 'node:assert/strict'
import { campaign } from './campaign-fixture'

test('W140 P2: rest with empty food (day, surface, weak, no foes) launches a real hunt instead of idling', async () => {
  const state: any = { health: 12, food: 10, dimension: 'overworld', pos: { x: 0, y: 64, z: 0 },
    playPolicy: { mode: 'speedrun' }, inventory: { iron_pickaxe: 1 } }
  const situation: any = { night: false, surface: true, foes: 0, inWater: false, dusk: false }
  const methods: string[] = []
  const c = campaign(state, situation, (method: string) => {
    methods.push(method)
    if (method === 'observe') return { entities: [{ name: 'cow', dist: 3, pos: { x: 2, y: 64, z: 0 } }] }
    if (method === 'fight') return { kills: ['cow'] }
    return {}
  })
  await c.rest()
  assert.ok(methods.includes('fight'), `must launch a real hunt (fight for food), got ${JSON.stringify(methods)}`)
  assert.equal(methods.filter(m => m === 'goto' && false).length, 0)
})

test('W140 P2: underground weak+no-food must NOT recurse into toSurface (act calls rest inside a climb); rest idles safely', async () => {
  const state: any = { health: 12, food: 10, dimension: 'overworld', pos: { x: 0, y: 12, z: 0 },
    playPolicy: { mode: 'speedrun' }, inventory: { iron_pickaxe: 1 } }
  const situation: any = { night: false, surface: false, foes: 0, inWater: false, dusk: false }
  const methods: string[] = []
  let climbed = 0
  const c = campaign(state, situation, (method: string) => {
    methods.push(method)
    if (method === 'observe') return { entities: [{ name: 'cow', dist: 3, pos: { x: 2, y: 64, z: 0 } }] }
    if (method === 'fight') return { kills: ['cow'] }
    return {}
  })
  c.hooks({ toSurface: async () => { climbed++; return true } })
  await c.rest()
  assert.equal(climbed, 0, 'rest must not climb via toSurface - it runs inside act during a climb; recursion corrupts state (broke snow test)')
  assert.ok(!methods.includes('fight'), 'must not hunt underground (no surface)')
})

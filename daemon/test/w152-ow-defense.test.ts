import test from 'node:test'
import assert from 'node:assert/strict'
import * as ow from '../src/ow-shield'

// W152 — поведенческая проверка цены щита против лучников (ow-shield.ts).
// Механика 1.21.11 (sim-world, jar): щит поднят — гасит стрелы спереди (SHIELDABLE arrow).

test('W152 щит: живые лучники поднимают цену щита выше route-prior (днём без щита vs skeleton)', () => {
  const inv = { iron_ingot: 1, oak_planks: 6, crafting_table: 1 }
  // днём без лучников route-prior не берёт щит (как в ow-shield.test)
  assert.equal(ow.price({ inventory: inv, hp: 20, night: false, surface: true, archers: 0 }).take, false)
  // член архер-угрозы > 0 и не уменьшает avoided
  const a1 = ow.price({ inventory: inv, hp: 20, night: false, surface: true, archers: 1 })
  const a0 = ow.price({ inventory: inv, hp: 20, night: false, surface: true, archers: 0 })
  assert.ok(a1.archerAvoided > 0)
  assert.ok(a1.avoidedS >= a0.avoidedS)
  // толпа лучников (3) днём tipping — щит becomes worth buying against skeleton-archers
  assert.equal(ow.price({ inventory: inv, hp: 20, night: false, surface: true, archers: 3 }).take, true,
    'три стрелка без щита — щит окупается даже днём (r1/s1+r1/s2)')
})

'use strict'
// W140 (barter-livelock графа PiglinBarter↔BastionBarter↔HuntEndermen): stall-gate — при K подряд пустых
// бартер-раундов (золото в рюкзаке, 0 сделок) граф должен сменить место/цену, а не крутить тот же бастион.
import test from 'node:test'
import assert from 'node:assert/strict'
import * as BF from '../src/barter-flow'

test('W140 stallGate: K consecutive empty barter rounds with gold carried → change place/price', () => {
  // 3 подряд пустых раунда, золото 18 (stock>=18) → смена места/цены.
  assert.equal(BF.stallGate(3, { gold_ingot: 18 }), true)
  // 4 подряд, золотой блок (stock=36) → true.
  assert.equal(BF.stallGate(4, { gold_block: 2 }), true)
  // Меньше K (2 < 3) → ещё не пора.
  assert.equal(BF.stallGate(2, { gold_ingot: 18 }), false)
  // Золота мало (< 18) → не пора (нечем торговать).
  assert.equal(BF.stallGate(3, { gold_ingot: 17 }), false)
  // Кастомный порог k=2.
  assert.equal(BF.stallGate(2, { gold_ingot: 18 }, 2), true)
  assert.equal(BF.stallGate(1, { gold_ingot: 18 }, 2), false)
  // Один成功的 раунд (emptyRounds=0) → false.
  assert.equal(BF.stallGate(0, { gold_ingot: 18 }), false)
})

test('W140: retry/ready contract unchanged (r4/r6)', () => {
  assert.equal(BF.retry({ barterRetry: 'нет места', ingotsTraded: 0 }, { gold_block: 2 }), true)
  assert.equal(BF.retry({ barterRetry: 'нет места', ingotsTraded: 0 }, { gold_ingot: 17 }), false)
  assert.equal(BF.retry({ barterRetry: 'нет места', ingotsTraded: 2 }, { gold_block: 2 }), false)
  assert.equal(BF.retry({ ingotsTraded: 0 }, { gold_ingot: 18 }), false)
})
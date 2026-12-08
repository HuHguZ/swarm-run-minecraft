'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import { markPearls, barterReport } from '../src/barter-marks'
test('first ten pearls timestamp persists after spending pearls or later samples', () => {
  const marks: Record<string, any> = {} as Record<string, any>; markPearls(marks, { ender_pearl: 9 }, 60)
  assert.equal(marks.pearls10, undefined)
  markPearls(marks, { ender_pearl: 10 }, 719); markPearls(marks, { ender_pearl: 0 }, 730)
  assert.equal(marks.pearls10, 719 / 60)
})
test('a sample after the 12-minute deadline cannot count as a timely success', () => {
  const marks = markPearls({} as Record<string, any>, { ender_eye: 4, ender_pearl: 6 }, 721)
  assert(marks.pearls10 > 12)
})

test('open seek and sheltered barter receipts are counted once alongside campaign summaries', () => {
  const log = [
    '[11:45:39 + 12м] bastion    bastion {"x":1} → done note: Золотых блоков 5, сундуков 0, слитков пиглинам 3.',
    '[11:45:39 + 12м] bastion    бастион (ад): золотых блоков 5, слитков пиглинам 3, в рюкзаке {}',
    '[11:49:12 + 26м] bastion    pearls {"mode":"seek"} → done note: Поиск торговцев: сделок 24 слитков за 2 раундов',
    '[11:49:12 + 26м] bastion    бастион (ад): повтор торга после эвакуации — слитков 24',
    '[11:50:04 + 32м] bastion    pearls {"mode":"seek"} → done | note: Поиск торговцев: сделок 21 слитков за 2 раундов'
  ].join('\n')
  assert.equal(barterReport(log).goldBlocks, 5)
  assert.equal(barterReport(log).ingotsTraded, 48)
  const explicit = '[11:52:00 + 36м] bastion    bastion {"mode":"barter"} → done note: Золотых блоков 0, сундуков 0, слитков пиглинам 2.'
  assert.equal(barterReport(log + '\n' + explicit, 2).ingotsTraded, 50)
})

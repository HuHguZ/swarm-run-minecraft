'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import { useAt } from '../src/cast1'
import { bucket } from '../src/session/equipment'

test('a water scoop from inside a pool returns to shore within the bucket action', async t => {
  const bot = { entity: { isInWater: true, position: new Vec3(65, 60, 14) }, blockAt: () => ({ name: 'air' }) }
  const ctl = { aborted: false }
  const session = { require: () => bot, updateMovements() {}, runIntent: (_, run) => run(ctl) }
  const fill = t.mock.method(require('../src/obsidian'), 'fillBucket', async () => ({ filled: true, have: 'water_bucket' }))
  const swim = t.mock.method(require('../src/movement/escape-water'), 'escapeWater', async (body, control, options) => {
    assert.equal(body, bot); assert.equal(control, ctl); assert.equal(options.visibleOnly, true)
    return { ok: true }
  })
  assert.equal((await bucket.call(session)).shore.ok, true)
  bot.entity.isInWater = false
  assert.equal((await bucket.call(session)).shore, undefined)
  bot.entity.isInWater = true
  fill.mock.mockImplementation(async () => ({ filled: false }))
  assert.equal((await bucket.call(session)).filled, false)
  assert.equal(swim.mock.callCount(), 1)
})

test('bucket re-aims after click spacing, before sending use_item', async () => {
  const aim = new Vec3(2, 0.8, 0); let gaze; let empty = 1; let sent
  const bot = { _ndCast1Last: Date.now(), heldItem: { name: 'bucket' },
    inventory: { items: () => empty ? [{ name: 'bucket', count: 1 }] : [{ name: 'water_bucket', count: 1 }] },
    lookAt: async p => { gaze = p }, activateItem: () => { sent = gaze; empty = 0 } }
  const timer = setTimeout(() => { gaze = new Vec3(99, 99, 99) }, 15)
  try { assert.equal(await useAt(bot, aim, 'bucket', { tries: 1, wait: 20 }), true); assert.equal(sent, aim) }
  finally { clearTimeout(timer) }
})

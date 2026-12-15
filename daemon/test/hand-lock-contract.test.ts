'use strict'
// NeuroDown 2.0 Stage 2.1 — 100% behavioral contract tests for unified HandLock (daemon/src/tactics/hand-lock.ts).
import test = require('node:test')
import assert = require('node:assert/strict')
import { HAND_PRIORITY, HandLock } from '../src/tactics/hand-lock'

test('HAND-1: active eat (CONSUME=80) blocks BlockOff (BUILD=40), dig/attack (WORK=20), and shield (DEFENSE=60) from stealing the hand', () => {
  const lock = new HandLock()
  assert.equal(lock.acquire('eat-meal', 'consume', HAND_PRIORITY.CONSUME, 1600, 10000), true)
  assert.equal(lock.canEquip('block-off', HAND_PRIORITY.BUILD, 10500), false, 'BlockOff must NOT steal hand mid-eat')
  assert.equal(lock.acquire('block-off', 'build', HAND_PRIORITY.BUILD, 1000, 10500), false)
  assert.equal(lock.canEquip('mine-pick', HAND_PRIORITY.WORK, 10500), false, 'dig/work must NOT steal hand mid-eat')
  assert.equal(lock.canEquip('shield-guard', HAND_PRIORITY.DEFENSE, 10500), false, 'shield must NOT steal hand mid-eat')
  assert.equal(lock.canEquip('eat-meal', HAND_PRIORITY.CONSUME, 10500), true, 'current owner keeps hand access')
  assert.equal(lock.current(10500)?.owner, 'eat-meal')
})

test('HAND-2: L4_EMERGENCY (100: lava/bucket/FR) immediately preempts active eat (CONSUME=80)', () => {
  const lock = new HandLock()
  assert.equal(lock.acquire('eat-meal', 'consume', HAND_PRIORITY.CONSUME, 1600, 10000), true)
  assert.equal(lock.canEquip('lava-bucket', HAND_PRIORITY.L4_EMERGENCY, 10400), true, 'L4 emergency must be allowed to equip over eat')
  assert.equal(lock.acquire('lava-bucket', 'emergency', HAND_PRIORITY.L4_EMERGENCY, 2000, 10400), true, 'L4 emergency must preempt eat')
  assert.equal(lock.current(10400)?.owner, 'lava-bucket')
  assert.equal(lock.current(10400)?.kind, 'emergency')
  assert.equal(lock.acquire('eat-meal', 'consume', HAND_PRIORITY.CONSUME, 1600, 10500), false, 'eat cannot preempt active L4 emergency')
})

test('HAND-3: same-owner acquire is idempotent and refreshes TTL without blocking itself', () => {
  const lock = new HandLock()
  assert.equal(lock.acquire('eat-meal', 'consume', HAND_PRIORITY.CONSUME, 1000, 10000), true)
  assert.equal(lock.acquire('eat-meal', 'consume', HAND_PRIORITY.CONSUME, 1600, 10600), true)
  const lease = lock.current(11500)
  assert.ok(lease, 'renewed lease must still be active at t=11500')
  assert.equal(lease.acquiredAt, 10000, 'idempotent renewal preserves original acquiredAt')
  assert.equal(lease.expiresAt, 12200, 'idempotent renewal extends expiresAt')
})

test('HAND-4: lock auto-expires cleanly by now without leaking', () => {
  const lock = new HandLock()
  assert.equal(lock.acquire('eat-meal', 'consume', HAND_PRIORITY.CONSUME, 1600, 20000), true)
  assert.equal(lock.canEquip('block-off', HAND_PRIORITY.BUILD, 21599), false, 'still locked 1ms before expiry')
  assert.equal(lock.current(21600), null, 'lease must auto-expire at exact expiresAt')
  assert.equal(lock.canEquip('block-off', HAND_PRIORITY.BUILD, 21600), true, 'lower priority allowed immediately after expiry')
  assert.equal(lock.acquire('block-off', 'build', HAND_PRIORITY.BUILD, 800, 21600), true)
})

test('HAND-5: release only drops lock for matching owner and clear resets unconditionally', () => {
  const lock = new HandLock()
  assert.equal(lock.acquire('eat-meal', 'consume', HAND_PRIORITY.CONSUME, 1600, 30000), true)
  assert.equal(lock.release('block-off'), false, 'wrong owner cannot release another owner lock')
  assert.equal(lock.current(30100)?.owner, 'eat-meal')
  assert.equal(lock.release('eat-meal'), true, 'matching owner releases lock')
  assert.equal(lock.current(30100), null)

  assert.equal(lock.acquire('lava-bucket', 'emergency', HAND_PRIORITY.L4_EMERGENCY, 3000, 30200), true)
  lock.clear()
  assert.equal(lock.current(30200), null, 'clear() resets lock unconditionally')
})

'use strict'
import { cjsContext } from './cjs-context'
import test = require('node:test')
import assert = require('node:assert/strict')
import * as fs from 'fs'
import * as os from 'os'
import path = require('path')
import T = require('../src/telemetry')

test('W130/s5: ресурс после действия берётся из ответа, даже если последний sense видел четыре кирки', () => {
  const old = { pickLeft: 389 }
  const after = T.snapshot({ inventory: {}, pickLeft: 0 }, old)
  assert.equal(after.res.swings, 0)
  assert.equal(T.snapshot({ inventory: { stone_pickaxe: 1 }, pickLeft: 131 }, old).res.swings, 131)
  assert.equal(T.snapshot({ inventory: { stone_pickaxe: 4 } }, old).res.swings, 389)
})

test('resources: counters and best tools from inventory', () => {
  const r = T.resources({ raw_iron: 3, iron_ingot: 2, oak_log: 4, white_bed: 1, ender_pearl: 6, stone_pickaxe: 1, iron_pickaxe: 1, cobblestone: 20 })
  assert.equal(r.iron, 5)
  assert.equal(r.logs, 4)
  assert.equal(r.beds, 1)
  assert.equal(r.pearls, 6)
  assert.equal(r.pick, 'iron')
  assert.equal(r.cobble, 20)
})

test('W130/s5: a barter bottle alone is not evidence of fire resistance', () => {
  const inventory = { potion: 1 }
  const unknown = T.snapshot({ inventory })
  const water = T.snapshot({ inventory, potions: { water: 1 } })
  const fire = T.snapshot({ inventory, potions: { fire_resistance: 1 } })
  const mixed = T.snapshot({ inventory: { potion: 2, splash_potion: 1 },
    potions: { water: 1, long_fire_resistance: 1, splash_fire_resistance: 1 } })
  assert.equal(unknown.res.fireRes, undefined)
  assert.equal(T.snapshot({ inventory, potions: { unknown: 1 } }).res.fireRes, undefined)
  assert.equal(water.res.fireRes, 0)
  assert.equal(fire.res.fireRes, 1)
  assert.equal(mixed.res.fireRes, 2)
  assert.equal(T.delta(water, fire)['fireRes'], 1)
  assert.equal(T.delta(unknown, fire)['fireRes'], undefined)
  assert.equal(T.delta({ res: { fireRes: 1 } }, water)['fireRes'], undefined)
})

test('delta: only changed counters, tool upgrades by name', () => {
  const a = { res: { iron: 2, pick: 'stone', logs: 4 } }
  const b = { res: { iron: 7, pick: 'iron', logs: 4, beds: 1 } }
  assert.deepEqual(T.delta(a, b), { iron: 5, pick: 'iron', beds: 1 })
})

test('outcome: done is ok, death and failure codes are not', () => {
  assert.equal(T.outcome({ status: 'done', detail: {} as Record<string, any> }).ok, true)
  assert.equal(T.outcome({ status: 'done', code: 'NO_PATH', detail: {} as Record<string, any> }).ok, false)
  const d = T.outcome({ status: 'interrupted', by: { type: 'death' }, detail: {} as Record<string, any> })
  assert.equal(d.ok, false)
  assert.equal(d.death, true)
  assert.match(T.outcome({ status: 'failed', detail: { stopped: 'лава у 1,2,3' } }).why, /лава/)
})

test('record: JSONL next to the campaign log; ND_TELEMETRY=0 disables', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nd-tel-'))
  const prev = { log: process.env.ND_CAMPAIGN_LOG, off: process.env.ND_TELEMETRY, skills: process.env.ND_SKILLS_LOG }
  delete process.env.ND_SKILLS_LOG
  process.env.ND_CAMPAIGN_LOG = path.join(dir, 'slot-1-120000.campaign.log')
  try {
    assert.equal(T.file(), path.join(dir, 'slot-1-120000.skills.jsonl'))
    T.record({ level: 'act', skill: 'mine', ok: true })
    const rows = fs.readFileSync(T.file(), 'utf8').trim().split('\n').map(l => JSON.parse(l))
    assert.equal(rows.length, 1)
    assert.equal(rows[0].skill, 'mine')
    assert.ok(rows[0].ver && rows[0].ver.code)
    process.env.ND_TELEMETRY = '0'
    T.record({ level: 'act', skill: 'goto' })
    assert.equal(fs.readFileSync(T.file(), 'utf8').trim().split('\n').length, 1)
  } finally {
    if (prev.log === undefined) delete process.env.ND_CAMPAIGN_LOG; else process.env.ND_CAMPAIGN_LOG = prev.log
    if (prev.off === undefined) delete process.env.ND_TELEMETRY; else process.env.ND_TELEMETRY = prev.off
    if (prev.skills !== undefined) process.env.ND_SKILLS_LOG = prev.skills
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('code version changes when an extracted child skill changes, but ignores generated JavaScript', () => {
  const vm: typeof import('node:vm') = require('node:vm')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nd-version-'))
  const sourceDir = path.join(dir, 'daemon', 'src')
  fs.mkdirSync(path.join(sourceDir, 'combat'), { recursive: true })
  const child = path.join(sourceDir, 'combat', 'rescue.ts')
  fs.writeFileSync(child, 'export const rescue = 1\n')
  const source = fs.readFileSync(require.resolve('../src/telemetry'), 'utf8')
  const hash = () => {
    const module = { exports: {} as Record<string, any> }
    vm.runInNewContext(source, cjsContext({ module, exports: module.exports, __dirname: sourceDir, process,
      require: name => name === './game-clock' ? { snapshot: () => null } : name === './paths' ? (require('../src/paths') as typeof import('../src/paths')) : require(name) }))
    return module.exports.version().code
  }
  try {
    const before = hash()
    fs.writeFileSync(path.join(sourceDir, 'combat', 'rescue.js'), 'generated content')
    assert.equal(hash(), before)
    fs.writeFileSync(child, 'export const rescue = 2\n')
    assert.notEqual(hash(), before)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

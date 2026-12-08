import { cjsContext } from './cjs-context'
import test = require('node:test')
import assert = require('node:assert/strict')
import * as fs from 'node:fs'
import path = require('node:path')
import * as vm from 'node:vm'
import { createRequire } from 'node:module'
import { GameClock, wall } from '../src/game-clock'

for (const death of [false, true]) test(death
  ? 'a death in the same poll as the dragon kill invalidates the run after a UTF-8 server log prefix'
  : 'fresh campaign observer records a stopped campaign even after its game clock freezes', async () => {
  const file = require.resolve('../scenes/ow/try-lab-fresh')
  const local = createRequire(file)
  const clock = new GameClock({ manual: true, epoch: 0 })
  const rows: any[] = []
  const connects: boolean[] = []
  let bootstrapAttempts = 0
  const child = { on: (_name, fn) => setImmediate(() => fn(0)), kill() {} }
  const kit = { randomReset: async () => {}, cmd: async () => {}, setDifficulty: async () => {}, gamerule: async () => {},
    serverLog: { followDragonKill: () => () => death ? '[12:34:56] [Server thread/INFO]: NeuroFarm1 has made the advancement [Free the End]' : null } }
  const mocks: any = {
    '../../src/game-clock': { now: () => clock.now(), wall: { ...wall, sleep: ms => wall.sleep(ms >= 1000 ? 1 : ms) } },
    '../lib/farm-bootstrap': { farmBootstrap: async rpc => {
      if (++bootstrapAttempts === 1) throw new Error('own collision columns did not become readable')
      return rpc('connect', { bootstrapPaused: true })
    } },
    '../lib/scene-kit': { connect: () => ({ ready: Promise.resolve(), heard: [], call: async (method, params: any = {}) => {
      if (method === 'connect') connects.push(params.bootstrapPaused)
      return { state: {} }
    } }),
      createKit: () => kit, sleep: ms => ms === 1000 ? Promise.resolve() : clock.sleep(ms),
      classify: () => 'blocked', campaignFacts: () => ({ miles: {}, codes: [] }) },
    child_process: { spawn: () => child },
    fs: { statSync: () => ({ size: Buffer.byteLength('до старта\n'.repeat(10)) }), writeFileSync() {},
      readFileSync: (file, encoding) => encoding
        ? (death && String(file).endsWith('.campaign.log') ? 'ДРАКОН УБИТ' : '')
        : Buffer.from('до старта\n'.repeat(10) + (death ? '[Server thread/INFO]: NeuroFarm1 was slain by Zombie\n' : '')),
      appendFileSync: (_file, row) => rows.push(JSON.parse(row)) }
  }
  const context: any = { require: name => mocks[name] || local(name), __dirname: path.dirname(file),
    process: { env: { UNTIL: 'dragon', MC_USERNAME: 'NeuroFarm1', DEATHS_MAX: '1', KEEP_INV: 'false', ND_MAP: '0' }, exit: () => {} },
    console: { log() {}, error: error => { throw error } }, setImmediate }
  vm.runInNewContext(fs.readFileSync(file, 'utf8').replace(/main\(\)\.catch\([\s\S]*$/, ''), cjsContext(context), { filename: file })
  let timer
  try {
    await Promise.race([context.main(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('observer hung on a stopped game clock')), 1000) })])
    assert.equal(rows.length, 1)
    assert.equal(rows[0].ok, false)
    assert.equal(rows[0].stoppedBy, death ? 'смертей 1' : 'кампания вышла (0)')
    assert.equal(rows[0].deathCount, Number(death))
    assert.equal(rows[0].reachedAt, null)
    assert.equal(bootstrapAttempts, 2)
    assert.deepEqual(connects, [true, false], 'farm readiness stays paused until the scene hands off to the campaign')
    assert.equal(clock.now(), 0, 'lifecycle handling does not invent game ticks')
  } finally { clearTimeout(timer); clock.dispose() }
})

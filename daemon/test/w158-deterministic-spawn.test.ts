import { cjsContext } from './cjs-context'
import test = require('node:test')
import assert = require('node:assert/strict')
import * as fs from 'node:fs'
import path = require('node:path')
import * as vm from 'node:vm'
import { createRequire } from 'node:module'
import { GameClock, wall } from '../src/game-clock'
import { createKit, resolveRngSeed } from '../scenes/lib/scene-kit'

test('W158-1: resolveRngSeed handles single int, per-slot CSV, deterministic default, and invalid input', () => {
  assert.equal(resolveRngSeed('77'), 77)
  assert.equal(resolveRngSeed('15801,15802,15803,15804', { slot: 1 }), 15801)
  assert.equal(resolveRngSeed('15801,15802,15803,15804', { slot: 3 }), 15803)
  assert.equal(resolveRngSeed('15801,15802', { slot: 4 }), 15802)
  assert.equal(resolveRngSeed(undefined, { slot: 2, deterministic: true }), 15802)
  assert.equal(resolveRngSeed('', { slot: 4, deterministic: true }), 15804)
  assert.throws(() => resolveRngSeed('abc'), /не int/)
  assert.throws(() => resolveRngSeed('10,bad', { slot: 2 }), /не int/)
})

test('W158-2: createKit.randomReset uses DETERMINISTIC_SPAWN per-slot salt and per-slot CSV RNG_SEED', async () => {
  const prevDet = process.env.DETERMINISTIC_SPAWN
  const prevRng = process.env.RNG_SEED
  const prevSlot = process.env.FARM_SLOT
  try {
    const asked: string[] = []
    const kit = createKit({
      call: async (method: string, params: Record<string, any>) => {
        if (method === 'ask') asked.push(params.command)
        return { detail: { lines: ['Reset 4 random sequence(s)'] } }
      },
      heard: []
    })
    process.env.DETERMINISTIC_SPAWN = '1'
    delete process.env.RNG_SEED
    process.env.FARM_SLOT = '3'
    assert.equal(await kit.randomReset(), 15803)
    assert.deepEqual(asked, ['/random reset * 15803', '/execute in minecraft:the_nether run random reset * 15803'])

    asked.length = 0
    process.env.RNG_SEED = '9101,9102,9103,9104'
    process.env.FARM_SLOT = '2'
    assert.equal(await kit.randomReset(), 9102)
    assert.deepEqual(asked, ['/random reset * 9102', '/execute in minecraft:the_nether run random reset * 9102'])
  } finally {
    if (prevDet === undefined) delete process.env.DETERMINISTIC_SPAWN
    else process.env.DETERMINISTIC_SPAWN = prevDet
    if (prevRng === undefined) delete process.env.RNG_SEED
    else process.env.RNG_SEED = prevRng
    if (prevSlot === undefined) delete process.env.FARM_SLOT
    else process.env.FARM_SLOT = prevSlot
  }
})

for (const det of [false, true]) test(
  det
    ? 'W158-3a: try-lab-fresh with DETERMINISTIC_SPAWN=1 sets respawn_radius=0 and logs rngSeed + startPos'
    : 'W158-3b: try-lab-fresh without DETERMINISTIC_SPAWN leaves respawn_radius untouched',
  async () => {
    const file = require.resolve('../scenes/ow/try-lab-fresh')
    const local = createRequire(file)
    const clock = new GameClock({ manual: true, epoch: 0 })
    const rows: any[] = []
    const rules: Array<[string, string]> = []
    const child = { on: (_name: string, fn: (code: number) => void) => setImmediate(() => fn(0)), kill () {} }
    const kit = {
      randomReset: async () => (det ? 15801 : 424242),
      cmd: async () => {},
      setDifficulty: async () => {},
      gamerule: async (id: string, value: string) => { rules.push([id, value]) },
      serverLog: { followDragonKill: () => () => null }
    }
    const mocks: any = {
      '../../src/game-clock': { now: () => clock.now(), wall: { ...wall, sleep: (ms: number) => wall.sleep(ms >= 1000 ? 1 : ms) } },
      '../lib/farm-bootstrap': { farmBootstrap: async () => {} },
      '../lib/scene-kit': {
        connect: () => ({
          ready: Promise.resolve(),
          heard: [],
          call: async () => ({ state: { dimension: 'overworld', pos: { x: 12, y: 70, z: -8 }, inventory: {} } })
        }),
        createKit: () => kit,
        sleep: (ms: number) => ms === 1000 ? Promise.resolve() : clock.sleep(ms),
        classify: () => 'OTHER:кампания вышла (0)',
        campaignFacts: () => ({ miles: {}, codes: [] })
      },
      child_process: { spawn: () => child },
      fs: {
        statSync: () => ({ size: 0 }),
        writeFileSync () {},
        readFileSync: (_f: string, enc?: string) => (enc ? '' : Buffer.alloc(0)),
        appendFileSync: (_f: string, row: string) => rows.push(JSON.parse(row))
      }
    }
    const env: Record<string, string> = {
      UNTIL: 'dragon',
      MC_USERNAME: 'NeuroFarm1',
      DEATHS_MAX: '1',
      KEEP_INV: 'false',
      ND_MAP: '0',
      ...(det ? { DETERMINISTIC_SPAWN: '1' } : {})
    }
    const context: any = {
      require: (name: string) => mocks[name] || local(name),
      __dirname: path.dirname(file),
      process: { env, exit: () => {} },
      console: { log () {}, error: (error: unknown) => { throw error } },
      setImmediate
    }
    vm.runInNewContext(fs.readFileSync(file, 'utf8').replace(/main\(\)\.catch\([\s\S]*$/, ''), cjsContext(context), { filename: file })
    try {
      await context.main()
      assert.equal(rows.length, 1)
      if (det) {
        assert.ok(rules.some(([k, v]) => k === 'respawn_radius' && v === '0'), 'respawn_radius=0 must be set')
        assert.equal(rows[0].deterministicSpawn, true)
        assert.equal(rows[0].rngSeed, 15801)
        assert.deepEqual(rows[0].startPos, { x: 12, y: 70, z: -8 })
      } else {
        assert.ok(!rules.some(([k]) => k === 'respawn_radius'), 'respawn_radius must not be set without flag')
        assert.equal(rows[0].deterministicSpawn, undefined)
        assert.equal(rows[0].rngSeed, 424242)
      }
    } finally {
      clock.dispose()
    }
  }
)

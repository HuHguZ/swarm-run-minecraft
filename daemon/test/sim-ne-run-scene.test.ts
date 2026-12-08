import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { transformSync } from 'esbuild'
import { cjsContext } from './cjs-context'
import { REPO_ROOT } from '../src/paths'
import { netherPass } from '../src/campaign/nether-progress'
import { netherToolsReady } from '../src/campaign/nether-supply'

const SCENE_TS = path.join(REPO_ROOT, 'daemon/scenes/nether/try-lab-ne-run.ts')

function loadScene (envOverrides: Record<string, string>, opts: {
  stopAtMeasure?: boolean
  watchSnapshots?: Array<{ dimension: string; health: number; food: number; inventory: Record<string, number> }>
  deaths?: string[]
  farmSlot?: string
  serverSeed?: string
  failInitialPortalBuilds?: boolean
} = {}) {
  const calls: Array<{ method: string; params: any }> = []
  const commands: Array<{ text: string; paused: boolean }> = []
  const gamerules: Array<{ rule: string; value: string }> = []
  const written: string[] = []
  let randomResetCalls = 0
  let paused = false
  let now = 100000
  let spawnEnv: Record<string, any> | null = null
  const measured = new Error('measurement boundary')

  let state: any = {
    dimension: 'overworld',
    health: 20,
    food: 20,
    pos: { x: 8, y: 64, z: -8 },
    tactics: { threatLevel: 0 },
    inventory: { iron_pickaxe: 1, stone_pickaxe: 3, shield: 1, water_bucket: 1, flint_and_steel: 1 },
    clock: { serverTicks: 100 }
  }
  let snapIdx = 0

  const call = async (method: string, params: any = {}) => {
    calls.push({ method, params })
    now += 50
    if (method === 'connect') {
      if (params.bootstrapPaused !== undefined) paused = params.bootstrapPaused
      if (opts.stopAtMeasure && params.bootstrapPaused === false) throw measured
    }
    if (method === 'portal' && params.mode === 'enter') {
      state = { ...state, dimension: 'the_nether', pos: { x: 1, y: 64, z: -1 } }
      return { status: 'done', state, detail: { note: 'Я в Аду' } }
    }
    if (method === 'portal' && opts.failInitialPortalBuilds && params.mode !== 'build') {
      return { status: 'done', state, detail: { mode: 'build', built: false, lit: false, portalBlocks: 0, frame: { standing: 6, of: 10, failed: ['грань постановки не видна'] } } }
    }
    if (method === 'status' && opts.watchSnapshots && spawnEnv) {
      const snap = opts.watchSnapshots[Math.min(snapIdx, opts.watchSnapshots.length - 1)]
      snapIdx++
      state = { ...state, ...snap }
    }
    return { status: 'done', state, detail: { lit: true, physics: { onGround: true }, pickLeft: 643, state: { places: {} } } }
  }

  const command = async (text: string) => {
    commands.push({ text, paused })
    now += 50
    if (/^\/(clear|give|effect)\b/.test(text)) assert.equal(paused, true, `${text} must run while bootstrapPaused`)
    return { ok: true }
  }
  const kit = {
    cmd: command,
    must: command,
    gamerule: async (rule: string, value: string) => { gamerules.push({ rule, value }) },
    setDifficulty: async () => {},
    randomReset: async () => { randomResetCalls++; return 424242 },
    ensureWorld: async () => {}
  }
  const clock = { now: () => now, snapshot: () => ({ ticks: 100 }), wall: { now: () => now, sleep: async (ms: number) => { now += ms } } }
  const slot = opts.farmSlot || '2'
  const env: Record<string, string> = {
    FARM_SLOT: slot,
    ND_WS: `ws://127.0.0.1:${8800 + Number(slot)}`,
    MC_USERNAME: `NeuroFarm${slot}`,
    ND_SERVER_LOG: 'server.log',
    LAB_OUT: 'slot-out.jsonl',
    KEEPINV: 'false',
    ND_KNOWLEDGE: 'rsg',
    KIT: 'rsg',
    UNTIL: 'nether',
    EYES: '12',
    RODS: '7',
    MINUTES: '1',
    ...envOverrides
  }

  const src = fs.readFileSync(SCENE_TS, 'utf8')
  const js = transformSync(src.slice(0, src.lastIndexOf('main().catch')) + '\nmodule.exports = { main };', {
    loader: 'ts',
    format: 'cjs',
    target: 'node20'
  }).code

  const exitErr = new Error('process.exit')
  const context: any = {
    module: { exports: {} },
    __dirname: path.dirname(SCENE_TS),
    console: { log () {}, error () {} },
    process: {
      env,
      execPath: process.execPath,
      exit (code = 0) { (exitErr as any).code = code; throw exitErr }
    },
    require (id: string) {
      if (id === '../../src/game-clock') return clock
      if (id === '../lib/farm-bootstrap') return { farmBootstrap: async (rpc: any) => rpc('connect', { bootstrapPaused: true }) }
      if (id === '../lib/scene-kit') {
        return {
          connect: () => ({ ready: Promise.resolve(), call, heard: [] }),
          createKit: () => kit,
          sleep: async (ms: number) => { now += ms },
          classify: () => 'OK',
          campaignFacts: () => ({ miles: {}, lastStage: 'nether', codes: [] })
        }
      }
      if (id === '../lib/try-lab-ne-util') return { deaths: () => () => opts.deaths || [] }
      if (id === '../lib/scene-nether-entry') {
        return {
          prepareOverworldEntry: async () => state.pos,
          cleanupPreparationThreats: async () => [],
          confirmSurvivalReadiness: async (port: any) => { await port.sample(); return { ok: true } },
          entryDied: () => false
        }
      }
      if (id === '../../src/campaign/nether-supply') return { netherToolsReady }
      if (id === '../../src/barter-marks') return require('../src/barter-marks')
      if (id === '../../src/campaign/nether-progress') {
        return {
          deathFreeEnd: ({ reachedEnd, health, deaths }: any) => reachedEnd && health > 0 && deaths === 0,
          netherPass,
          bastionMetrics: () => [],
          explicitBarterMetrics: () => []
        }
      }
      if (id === 'child_process') {
        return {
          spawn: (_cmd: string, _args: string[], spawnOpts: any) => {
            spawnEnv = spawnOpts.env
            const listeners: Record<string, any> = {}
            return {
              on: (ev: string, fn: any) => { listeners[ev] = fn },
              kill: () => { listeners.exit?.(0) }
            }
          },
          execFileSync: (_cmd: string, args: string[]) => {
            const text = args.join(' ')
            if (/data get entity/.test(text)) return '20.0f'
            return ''
          }
        }
      }
      if (id === 'fs') {
        return {
          statSync: () => ({ size: 0 }),
          writeFileSync: () => {},
          appendFileSync: (_p: string, line: string) => { written.push(line) },
          readFileSync: (p: string) => {
            if (/server\.properties$/.test(p)) return `level-seed=${opts.serverSeed || '4961758722860627209'}\n`
            return ''
          }
        }
      }
      if (id === 'path') return path
      if (id === '../../src/paths') return require('../src/paths')
      throw new Error(`Unexpected scene dependency ${id}`)
    }
  }
  vm.runInNewContext(js, cjsContext(context), { filename: SCENE_TS })
  return {
    main: context.module.exports.main as () => Promise<void>,
    measured,
    exitErr,
    calls,
    commands,
    gamerules,
    written,
    getRandomResetCalls: () => randomResetCalls,
    getSpawnEnv: () => spawnEnv
  }
}

test('Level 2.5 try-lab-ne-run KIT=rsg enforces /random reset, keep_inventory=false in all 3 dims, and honest RSG kit', async () => {
  const f = loadScene({ KIT: 'rsg', KEEPINV: 'false', ND_KNOWLEDGE: 'rsg' }, { stopAtMeasure: true, farmSlot: '3' })
  await assert.rejects(f.main(), err => err === f.measured)

  assert.equal(f.getRandomResetCalls(), 1)
  assert.ok(f.gamerules.some(g => g.rule === 'keep_inventory' && g.value === 'false'))
  for (const dim of ['overworld', 'the_nether', 'the_end']) {
    assert.ok(
      f.commands.some(c => c.text === `/execute in minecraft:${dim} run gamerule keep_inventory false`),
      `missing keep_inventory=false in ${dim}`
    )
  }

  const gives = f.commands.filter(c => c.text.startsWith('/give ')).map(c => c.text)
  for (const mustHave of ['iron_pickaxe', 'stone_pickaxe 3', 'shield', 'water_bucket', 'flint_and_steel', 'cooked_mutton 10', 'cobblestone 64', 'crafting_table']) {
    assert.ok(gives.some(g => g.includes(`minecraft:${mustHave}`)), `KIT=rsg missing ${mustHave}`)
  }
  for (const forbidden of ['ender_pearl', 'blaze_rod', 'fire_resistance', 'iron_chestplate', 'iron_helmet', 'golden_boots']) {
    assert.ok(!gives.some(g => g.includes(forbidden)), `KIT=rsg must not grant ${forbidden}`)
  }
  assert.equal(f.commands.at(-1)?.text, '/clear @s minecraft:obsidian')
})

test('Level 2.5 try-lab-ne-run UNTIL=nether RODS=7 marks ok=true only on 12+ pearls, 7+ rods, 0 deaths, back in overworld', async () => {
  const passRun = loadScene({ KIT: 'rsg', UNTIL: 'nether', EYES: '12', RODS: '7', MINUTES: '2' }, {
    serverSeed: '3819436260285513926',
    watchSnapshots: [
      { dimension: 'the_nether', health: 20, food: 20, inventory: { ender_pearl: 12, blaze_rod: 7 } },
      { dimension: 'overworld', health: 20, food: 20, inventory: { ender_pearl: 12, blaze_rod: 7 } }
    ]
  })
  await assert.rejects(passRun.main(), err => err === passRun.exitErr && (err as any).code === 0)
  assert.equal(passRun.getSpawnEnv()?.ND_KNOWLEDGE, 'rsg')
  assert.equal(passRun.written.length, 1)
  const rec = JSON.parse(passRun.written[0])
  assert.equal(rec.ok, true)
  assert.equal(rec.netherPass, true)
  assert.equal(rec.scene, 'try-lab-ne-run')
  assert.equal(rec.until, 'nether')
  assert.equal(rec.knowledge, 'rsg')
  assert.equal(rec.keepInv, false)
  assert.equal(rec.kit, 'rsg')
  assert.equal(rec.seed, '3819436260285513926')
  assert.equal(rec.rodsNeed, 7)
  assert.equal(rec.deathCount, 0)

  // Only 6 rods (even though 6*2=12 eyes) must NOT pass when RODS=7 is requested.
  const shortRods = loadScene({ KIT: 'rsg', UNTIL: 'nether', EYES: '12', RODS: '7', MINUTES: '1' }, {
    watchSnapshots: [
      { dimension: 'overworld', health: 20, food: 20, inventory: { ender_pearl: 12, blaze_rod: 6 } }
    ]
  })
  await assert.rejects(shortRods.main(), err => err === shortRods.exitErr && (err as any).code === 0)
  const shortRec = JSON.parse(shortRods.written[0])
  assert.equal(shortRec.ok, false)
  assert.equal(shortRec.netherPass, false)
})

test('Level 2.5 try-lab-ne-run falls back to creative /fill portal pad + frame + fire when spawn terrain blocks RPC portal', async () => {
  const f = loadScene(
    { KIT: 'rsg', KEEPINV: 'false', ND_KNOWLEDGE: 'rsg' },
    { stopAtMeasure: true, farmSlot: '2', failInitialPortalBuilds: true }
  )
  await assert.rejects(f.main(), err => err === f.measured)

  const cmds = f.commands.map(c => c.text)
  assert.ok(cmds.some(t => /^\/fill .* minecraft:cobblestone$/.test(t)), 'expected /fill cobblestone pad')
  assert.ok(cmds.some(t => /^\/fill .* minecraft:obsidian$/.test(t)), 'expected /fill obsidian frame')
  assert.ok(cmds.some(t => /^\/setblock .* minecraft:fire$/.test(t)), 'expected /setblock fire ignition')
  assert.ok(
    f.calls.some(c => c.method === 'portal' && c.params?.mode === 'build' && c.params?.scan === 16),
    'expected native portal(mode=build, scan=16) adoption after /fill fallback'
  )
  assert.equal(f.commands.at(-1)?.text, '/clear @s minecraft:obsidian')
  assert.ok(f.commands.every(c => c.paused === true), 'all creative setup commands must run while bootstrapPaused')
})


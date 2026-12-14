'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as vm from 'node:vm'
import { createRequire } from 'node:module'
import { transformSync } from 'esbuild'
import { CAMPAIGN, campaignRequire, campaignVm, withSetters } from './campaign-source'
import { partSource } from './source-fixture'
import { cjsContext } from './cjs-context'

// ============================================================================
// W179-1 (w178-l25 s3@21m: blaze returned hp=2, food=17, 0 food on open bridge
//   94 bl. from portal -> rest() skipped foes check and jumped straight into
//   returnFromNether()->nether_tunnel under Blazes -> DIED):
//   rest() in Nether at hp<=4 without food far from portal (>12 bl.) runs
//   ne_burrow / flee FIRST before returnFromNether(), and aborts return if
//   still under active threat!
// ============================================================================

test('W179-1: rest() in Nether at hp=2 far from portal covers via ne_burrow/flee BEFORE returnFromNether', async () => {
  const runCase = async ({ threatAfter }: { threatAfter: number }) => {
    const calls: string[] = []
    const ctx = campaignVm(`
      state = {
        dimension: 'the_nether', health: 2, food: 17, pos: { x: 96, y: 77, z: 3 },
        inventory: { stone_pickaxe: 2, cobblestone: 60, netherrack: 200 },
        playPolicy: { mode: 'speedrun' }, tactics: { threatLevel: 1 }
      };
      sit = { surface: false, night: false, inWater: false, inLava: false, buried: false, foes: 0 };
      known.netherPortal = { x: 3, y: 75, z: -8 };
      known.portal = { x: 24, y: 63, z: -64 };
      died = false;
      resting = false;
      fighting = false;
      log = () => {};
      sense = async () => {};
      refresh = async () => {};
      setRestIdleUntil = () => {};
      returnFromNether = async () => { onCall('returnFromNether'); return false; };
      act = async (m) => {
        onCall(m);
        if (m === 'ne_burrow') return { status: 'done', detail: { ok: false, why: 'open bridge' } };
        if (m === 'flee') { state.tactics.threatLevel = threatAfterIn; }
        return { status: 'done', detail: {} };
      };
      module.exports = { rest };
    `, { globals: { threatAfterIn: threatAfter, onCall: (s: string) => calls.push(s) } })

    await ctx.module.exports.rest(16)
    return calls
  }

  // Subcase A: threat persists (threatLevel=2) -> ne_burrow + flee, 0 returnFromNether!
  const underFire = await runCase({ threatAfter: 2 })
  assert.deepEqual(underFire.slice(0, 2), ['ne_burrow', 'flee'])
  assert.equal(underFire.includes('returnFromNether'), false, `must abort returnFromNether while under fire at hp=2; calls=${JSON.stringify(underFire)}`)

  // Subcase B: threat cleared after flee (threatLevel=0) -> ne_burrow + flee FIRST, then returnFromNether!
  const cleared = await runCase({ threatAfter: 0 })
  assert.deepEqual(cleared.slice(0, 3), ['ne_burrow', 'flee', 'returnFromNether'])
})

// ============================================================================
// W179-2 (w178-l3 s1@16.9m suffocation at (39,59,4): sand collapsed in water ->
//   stepOutOfWall burned 9.2s sneaking into solid sand walls (hp 19->1) and
//   returned still_buried without digging!):
//   Real suffocation.ts freeIfBuried() with isInWater=true & blocked sides
//   caps wall-probe to <=2500ms and digs the underwater sand block while alive!
// ============================================================================

test('W179-2: underwater in_wall sand burial caps stepOutOfWall and digs sand alive instead of 9.2s still_buried', async () => {
  const Vec3: typeof import('vec3').Vec3 = require('vec3')
  const data = (require('minecraft-data') as typeof import('minecraft-data'))('1.21.11')
  ;(require('../src/gamedata') as typeof import('../src/gamedata')).fixMaterials(data)
  const Block = (require('prismarine-block') as typeof import('prismarine-block'))(data as any)

  let time = 100000
  let seq = 0
  const timers = new Map<number, { at: number; fn: () => void }>()
  const cells = new Map<string, string>()
  const controls: Record<string, boolean> = {}
  const digs: Array<{ name: string; ms: number; complete: boolean }> = []
  const ctl = { aborted: false, onAbort: [] as Array<() => void> }
  const position = new Vec3(0.5, 59, 0.5)
  const key = (p: any) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`
  const put = (p: any, name: string) => cells.set(key(p), name)
  const blockAt = (p: any) => {
    const q = p.floored()
    const name = cells.get(key(q)) ?? 'stone'
    const b = Block.fromStateId(data.blocksByName[name].defaultState, 0)
    b.position = q
    return b
  }
  put(position, 'water')
  put(position.offset(0, 1, 0), 'sand')
  put(position.offset(0, 2, 0), 'water')

  const clock = {
    now: () => time,
    setTimeout: (fn: () => void, ms: number) => { const id = ++seq; timers.set(id, { at: time + ms, fn }); return id },
    clearTimeout: (id: number) => timers.delete(id),
    sleep: (ms: number) => new Promise(resolve => clock.setTimeout(() => resolve(undefined), ms))
  }
  const bot: any = {
    health: 19, registry: data, physics: { sneakSpeed: 0.3 }, game: { dimension: 'overworld' },
    entity: { position, onGround: true, isInWater: true, height: 1.8, width: 0.6, effects: {}, metadata: [] },
    entities: {}, inventory: { items: () => [], slots: Array(46).fill(null) }, heldItem: null, blockAt,
    equip: async () => {},
    lookAt: async () => {},
    setControlState: (k: string, v: boolean) => { controls[k] = v },
    getControlState: (k: string) => !!controls[k],
    digTime: (b: any) => b.digTime(null, false, true, false, [], {}),
    dig: (b: any) => new Promise((resolve) => {
      const ms = bot.digTime(b)
      const rec = { name: b.name, ms, complete: false }
      digs.push(rec)
      clock.setTimeout(() => { put(b.position, 'water'); rec.complete = true; resolve(undefined) }, ms)
    }),
    stopDigging: () => {}
  }

  const file = path.join(__dirname, '../src/autopilot/suffocation.ts')
  const req = createRequire(file)
  const context: any = {
    module: { exports: {} }, console,
    process: { env: { ND_OW_BURIAL_STEP: '1' } },
    require: (name: string) => name === '../game-clock' ? clock
      : name === '../movement' ? { sleep: clock.sleep }
      : name === '../build' ? {
        withTimeout: (promise: Promise<any>, ms: number, msg: string) => {
          let id = 0
          return Promise.race([promise, new Promise((_, rej) => { id = clock.setTimeout(() => rej(new Error(msg)), ms) })]).finally(() => clock.clearTimeout(id))
        },
        placeBlockAt: async () => false
      } : req(name)
  }
  vm.runInNewContext(transformSync(fs.readFileSync(file, 'utf8'), { loader: 'ts', format: 'cjs' }).code, cjsContext(context), { filename: file })
  const auto: any = {
    ...context.module.exports, cfg: { lowHealth: 8 }, lastHp: 20, bodyBusy: () => true,
    session: { mcData: data, current: { name: 'unstuck' }, bus: { emit () {} }, journal: { append () {} } }
  }

  let done = false; let res: any; let err: any
  auto.freeIfBuried(bot, { ctl, force: true }).then((r: any) => { res = r; done = true }, (e: any) => { err = e; done = true })
  let lastDmgAt = time
  for (let tick = 0; tick < 300 && !done; tick++) {
    for (let i = 0; i < 12; i++) await Promise.resolve()
    if (done) break
    time += 50
    if (cells.get(key(position.offset(0, 1, 0))) === 'sand' && time - lastDmgAt >= 500) {
      bot.health = Math.max(0, bot.health - 1)
      lastDmgAt = time
    }
    for (const [id, t] of [...timers.entries()]) {
      if (t.at <= time) { timers.delete(id); t.fn() }
    }
  }

  assert.equal(err, undefined)
  assert.ok(res && res.freed === true, `must free bot from underwater sand; res=${JSON.stringify(res)}, hp=${bot.health}, digs=${JSON.stringify(digs)}`)
  assert.ok(digs.some(d => d.name === 'sand' && d.complete), `must dig sand block; digs=${JSON.stringify(digs)}`)
  assert.ok(bot.health >= 5, `must survive underwater sand burial with >=5 HP (not burn 9.2s to hp=1); hp=${bot.health}`)
})

// ============================================================================
// W179-3 (w178-l3 s1@15..17m: nightWork dug tunnel(north, 16) at y=59 right
//   under sandy riverbed y=62 -> sand collapse -> suffocation):
//   At y=56..63 at night with nearby surface water or carried sand, nightWorkStep
//   skips tunnel:* and chooses down:* instead!
// ============================================================================

test('W179-3: nightWorkStep skips shallow riverbed tunnel:* at y=59 near water/sand and picks down:* when fed', async () => {
  const runNight = async (food: number) => {
    const nightWork = partSource(CAMPAIGN, 'night-work-step', { ts: true })
    const acted: string[] = []
    const inventory: Record<string, number> = { stone_pickaxe: 2, cobblestone: 32, sand: 4, crafting_table: 1 }
    const ctx: any = {
      process: { env: { ND_NIGHT_WORK: '1', ND_NIGHT_WORK_SAFE: '1' } },
      require: campaignRequire,
      state: {
        dimension: 'overworld', health: 20, food, pos: { x: 39, y: 59, z: 11 },
        inventory, offHand: null, armor: {}, playPolicy: { mode: 'speedrun' }
      },
      sit: {
        surface: false, night: true, dusk: false, inWater: false, buried: false, foes: 0, pickLeft: 200,
        work: { block: 8, sky: 0, walls: 4, roof: true, floor: true, sealed: true, coverSeconds: 0.66 },
        fight: { order: [] }
      },
      known: {}, knownWater: { x: 43, y: 62, z: 12 }, died: false, strategyInterrupted: false, manualControl: false, stage: '-', OW_HEAR: false, heardLava: null, DEEP_Y: -54,
      LOGS: /_log$/, COBBLE: /^(cobblestone|cobbled_deepslate|blackstone)$/, PICK_STONE: /^(stone|iron|diamond)_pickaxe$/, PICK_IRON: /^iron_pickaxe$/,
      CAVE_FOES: /^(zombie|skeleton|creeper)$/, MOB_BLOCKED: /дойдёт до меня/, FOOD: /cooked_/, RAW: /^(beef|porkchop)$/,
      lavaSourceKnown: false, stairEntrance: { y: 63 }, surfaceShaft: null,
      gameClock: { now: () => 500000 }, log: () => {},
      dim: () => ctx.state.dimension, y: () => ctx.state.pos.y,
      have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? Number(v) : 0), 0),
      lighter: () => 0, portalBuckets: () => 1,
      READY: { nether: () => false, cast: () => false },
      portalFar: () => 999, near3: () => false, lavaApproachSeconds: () => 999,
      shieldOn: () => false, netherFoodNeed: () => 3,
      readMemory: async () => {}, refresh: async () => {}, sense: async () => {},
      spares: async () => {}, ensurePick: async () => true, spendIron: async () => {},
      torches: async () => {}, smeltAll: async () => {}, cook: async () => {},
      kitWaterHere: async () => false, approachCastLava: async () => {}, castForKit: async () => ({ detail: {} }),
      enterNether: async () => {}, leaveWater: async () => {}, waterNear: async () => false,
      foodReturnOffer: () => ({ repeat: 0, forage: 90 }),
      stageRun: () => async () => {},
      intelligence: {
        environment: { observe: async () => ({ health: 20 }) },
        registry: { get: () => ({ estimateRisk: () => 0.04 }) }
      },
      structureValue: { SECONDS: { iron: 152 } },
      call: async () => ({ detail: { spots: [] } }),
      act: async (method: string, params: any = {}) => {
        acted.push(`${method}:${params.direction || params.mode || ''}`)
        if (method === 'observe') return { status: 'done', detail: { blocks: [], entities: [] } }
        if (method === 'dig_down') { ctx.state.pos.y -= 6; return { status: 'done', detail: { dug: 6, steps: 6 } } }
        return { status: 'done', detail: {} }
      }
    }
    const code = `${nightWork}\nmodule.exports = { nightWorkStep };`
    const mod = { exports: {} as any }
    vm.runInNewContext(transformSync(code, { loader: 'ts', format: 'cjs' }).code, cjsContext(withSetters({ ...ctx, module: mod, exports: mod.exports })))
    await mod.exports.nightWorkStep()
    return acted
  }

  // Exact s1@16m state (y=59, food=13, sand+water): 0 shallow riverbed tunnels!
  const hungryActed = await runNight(13)
  assert.equal(hungryActed.some(a => a.startsWith('tunnel:')), false, `must NOT dig shallow riverbed tunnel at y=59; acted=${JSON.stringify(hungryActed)}`)

  // Fed state (y=59, food=18, sand+water): skips tunnel:* and descends via dig_down:*!
  const fedActed = await runNight(18)
  assert.equal(fedActed.some(a => a.startsWith('tunnel:')), false, `must NOT dig shallow riverbed tunnel at y=59; acted=${JSON.stringify(fedActed)}`)
  assert.ok(fedActed.some(a => a.startsWith('dig_down:')), `must descend via dig_down:* instead; acted=${JSON.stringify(fedActed)}`)
})

// ============================================================================
// W179-4 (w178-l3 s3@57.8m & s2@99.3m Skeleton after ReturnHome with food<=6):
//   A) At night on y=42 with food=5, 0 food -> toSurface refuses to pop out
//      onto the night surface (returns false, 0 surface calls)!
//   B) Deep underground at y=-54 with food=4, 0 food, stone_pickaxe & cobble ->
//      toSurface climbs via sealed tunnel(up) instead of open cave surface()!
// ============================================================================

test('W179-4: toSurface stops before night surface at food<=6 (0 food) and uses sealed tunnel(up) deep underground', async () => {
  const runToSurface = async ({ yPos, night, food }: { yPos: number; night: boolean; food: number }) => {
    const acts: Array<{ m: string; p: any }> = []
    const ctx = campaignVm(`
      state = {
        dimension: 'overworld', health: 18, food: foodIn, pos: { x: 56, y: yIn, z: -105 },
        inventory: { stone_pickaxe: 2, cobblestone: 80, stone_sword: 1 },
        playPolicy: { mode: 'speedrun' }, tactics: { threatLevel: 0 }
      };
      sit = { surface: false, night: nightIn, inWater: false, foes: 0 };
      stairEntrance = null;
      died = false;
      strategyInterrupted = false;
      log = () => {};
      sense = async () => {};
      spares = async () => {};
      ensurePick = async () => true;
      act = async (m, p = {}) => {
        onAct(m, p);
        if (m === 'tunnel' && p.direction === 'up') {
          state.pos.y += 24;
          if (state.pos.y >= 64) sit.surface = true;
        }
        return { status: 'done', detail: {} };
      };
      module.exports = { toSurface };
    `, { globals: { yIn: yPos, nightIn: night, foodIn: food, onAct: (m: string, p: any) => acts.push({ m, p }) } })
    const ok = await ctx.module.exports.toSurface(1)
    return { ok, acts }
  }

  // Case A: night at y=42, food=5, 0 food -> refuses to emerge onto night surface!
  const nightPop = await runToSurface({ yPos: 42, night: true, food: 5 })
  assert.equal(nightPop.ok, false)
  assert.equal(nightPop.acts.some(a => a.m === 'surface'), false, `must NOT emerge onto night surface at food=5; acts=${JSON.stringify(nightPop.acts)}`)

  // Case B: deep y=-54, food=4, 0 food -> sealed tunnel(up), 0 open surface()!
  const deepShaft = await runToSurface({ yPos: -54, night: false, food: 4 })
  assert.equal(deepShaft.acts[0]?.m, 'tunnel', `must climb via sealed tunnel(up) deep underground at food=4; acts=${JSON.stringify(deepShaft.acts)}`)
  assert.equal(deepShaft.acts[0]?.p?.direction, 'up')
  assert.equal(deepShaft.acts.some(a => a.m === 'surface'), false)
})

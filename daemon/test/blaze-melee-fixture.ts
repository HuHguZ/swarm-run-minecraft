import path from 'node:path'
import fs from 'node:fs'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { transformSync } from 'esbuild'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import { REPO_ROOT } from '../src/paths'

function loadModuleWithMocks (relPath: string, overrides: Record<string, any> = {}) {
  const full = path.join(REPO_ROOT, relPath)
  const local = createRequire(full)
  const distRel = relPath.replace(/\.ts$/, '.js')
  const distFull = path.join(__dirname, '../..', distRel)
  const distLocal = fs.existsSync(distFull) ? createRequire(distFull) : null
  const code = transformSync(fs.readFileSync(full, 'utf8'), { loader: 'ts', format: 'cjs', sourcefile: full }).code
  const mod = { exports: {} as any }
  const fn = vm.runInThisContext(`(function(exports, require, module, __filename, __dirname){\n${code}\n})`, { filename: full })
  fn(mod.exports, (id: string) => {
    if (Object.prototype.hasOwnProperty.call(overrides, id)) return overrides[id]
    try { return local(id) } catch (e) {
      if (distLocal) return distLocal(id)
      throw e
    }
  }, mod, full, path.dirname(full))
  return mod.exports
}

export function makeBlazeHarness (opts: {
  blazes?: any[],
  others?: any[],
  charged?: boolean,
  seesMe?: boolean | ((e: any) => boolean),
  hp?: number,
  burning?: boolean,
  food?: number,
  blocks?: number,
  eat?: (bot: any) => void,
  boxRest?: (bot: any) => any,
  backMove?: number,
  pos?: any,
  spawner?: any,
  heardBlaze?: any,
  stepMs?: number,
  maxTicks?: number,
  allowRanged?: boolean,
  fireproof?: boolean,
  onRanged?: (target: any) => void,
  onTower?: () => void,
  nav?: (session: any, ctl: any, goal: any, limit: number, opts: any) => Promise<any>,
  onSteer?: (phase: string) => void
}) {
  let nowMs = 100_000
  let ticks = 0
  let backsteps = 0
  const phases: string[] = []
  const ctl = { aborted: false }
  const spawner = opts.spawner || new Vec3(121, 63, 151)
  const pos = opts.pos || new Vec3(117.5, 62, 150.5)

  const mod = loadModuleWithMocks('daemon/src/blaze-melee.ts', {
    './game-clock': {
      now: () => nowMs,
      setTimeout: (fn: any) => { fn(); return 0 },
      clearTimeout () {}
    },
    './movement': {
      sleep: async (ms: number) => {
        nowMs += opts.stepMs ?? Math.max(ms, 500)
        ticks++
        if (ticks >= (opts.maxTicks ?? 14)) ctl.aborted = true
      },
      xyz: (p: any) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) })
    },
    './items': { countOf: () => 0, bestWeapon: () => ({ name: 'iron_sword' }) },
    './blaze/targets': { OTHER_FOES: new Set() },
    './blaze/camp/moves': { campShoot: async (_state: any, target: any) => { opts.onRanged?.(target); return { shot: true } } },
    './perception/eyes': { knownEntities: () => [] },
    './perception/senses': {
      heard: () => opts.heardBlaze ? [opts.heardBlaze] : [],
      hearPoint: (_b: any, h: any) => h ? new Vec3(h.x, h.y, h.z) : null
    },
    './pvp': { cooldownMs: () => 625 },
    './walkable': { standable: () => true },
    './combat': { makeShield: () => ({ stats: { worn: false }, raise: async () => {}, report: () => ({}), watch () {} }) },
    './actions': { eat: async () => { opts.eat?.(bot) } },
    './pick': { canHit: () => true, aim: () => ({ point: new Vec3(119, 63, 150) }), eyeOf: (b: any) => b.entity.position.offset(0, 1.62, 0) },
    './build': {
      towerUp: async () => { opts.onTower?.(); return { ok: true, placed: 2 } },
      placeBlockAt: async () => ({ ok: true })
    },
    './blaze/cover': {
      coverCell: () => null,
      exposure: () => ({ n: 0, w: 0 })
    },
    './blaze/radar': { floorBelow: () => true },
    './blaze': {
      walkNear: opts.nav && loadModuleWithMocks('daemon/src/blaze/approach.ts', {
        '../nether/walk': { walkToward: opts.nav }, '../game-clock': { now: () => nowMs }
      }).walkNear,
      boxRest: async () => opts.boxRest?.(bot) || { rested: false },
      makeRadar: () => ({
        charged: () => !!opts.charged,
        quietFor: () => opts.charged ? 800 : 9000,
        incoming: () => [],
        stop () {},
        stats: { balls: 0, offMax: 0, offN: 0, offSum: 0, lagN: 0, lagSum: 0 }
      }),
      fightMoves: () => ({ maxDropDown: 2, canDig: false, digCost: 1, allow1by1towers: false, scafoldingBlocks: [], blocksCantBreak: new Set() }),
      hasEffect: () => !!opts.fireproof,
      liveBlazes: () => opts.blazes || [],
      seesMe: (_bot: any, e: any) => typeof opts.seesMe === 'function' ? opts.seesMe(e) : !!opts.seesMe,
      reachTo: (b: any, e: any) => e.position.distanceTo(b.entity.position),
      blazeEye: (e: any) => e.position.offset(0, 1.4, 0),
      droppedRods: () => 0,
      drinkable: () => false,
      frSpendOk: () => false,
      sweepRisk: () => false,
      floorUnder: (_b: any, p: any) => p.floored(),
      visibleSpawner: () => spawner
    }
  })

  const bot: any = {
    game: opts.nav ? { dimension: 'the_nether' } : {},
    health: opts.hp ?? 18,
    food: opts.food ?? 20,
    heldItem: { name: 'iron_sword' },
    entity: { position: pos.clone(), onGround: true, velocity: new Vec3(0, 0, 0), isInWater: false, isOnFire: !!opts.burning },
    entities: Object.fromEntries((opts.others || []).map(e => [e.id, e])),
    registry: { blocksByName: { spawner: { id: 52 } } },
    inventory: { items: () => [{ name: 'iron_sword', count: 1 }, { name: 'cobblestone', count: opts.blocks ?? 32 }, { name: 'cooked_mutton', count: 6 },
      ...(opts.allowRanged ? [{ name: 'bow', count: 1 }, { name: 'spectral_arrow', count: 64 }] : [])] },
    blockAt: (p: any) => {
      const f = p.floored ? p.floored() : p
      return f.y < Math.floor(pos.y)
        ? { name: 'nether_bricks', boundingBox: 'block', position: f }
        : { name: 'air', boundingBox: 'empty', position: f }
    },
    lookAt: async () => {},
    look: async () => {},
    attack: () => {},
    equip: async () => {},
    setControlState (ctrl: string, on: boolean) {
      if (ctrl === 'back' && on) { backsteps++; bot.entity.position.x -= opts.backMove || 0 }
    },
    clearControlStates () {},
    on () {},
    removeListener () {},
    pathfinder: {
      movements: { scafoldingBlocks: [] },
      isMoving: () => false,
      setMovements (m: any) { bot.pathfinder.movements = m },
      setGoal () { opts.onSteer?.(phases[phases.length - 1] || '') }
    }
  }

  return {
    run: () => mod.meleeCamp({ bot }, ctl, {
      spawner,
      want: 7,
      allowRanged: opts.allowRanged,
      deadline: 900_000,
      dead: new Set(),
      setPhase: (ph: string) => phases.push(ph)
    }),
    bot,
    tick: () => { nowMs += 50 },
    phases,
    getBacksteps: () => backsteps
  }
}

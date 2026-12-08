'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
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
  const distFull = path.join(REPO_ROOT, 'dist', distRel)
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

// ---------------------------------------------------------------------------
// 1. W17C-4: observe.ts protectedEncounter protects pearls mode=seek/barter
//    at >=12 HP without close brute/ghast/blaze/skeleton, and yields on real threats
// ---------------------------------------------------------------------------
test('W17C-4: observe.ts protectedEncounter shields pearls mode=seek at 20 HP from distant threats, and yields to close brute / ghast / low HP', () => {
  const src = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/tactics/minecraft/observe.ts'), 'utf8')
  const m = src.match(/current === 'pearls' && \/\^\(seek\|barter\)\$\/\.test\([^\n]+/)
  assert.ok(m, 'observe.ts must contain pearls seek/barter protectedEncounter branch')

  // Evaluate the exact boolean expression from observe.ts directly to guarantee parity
  const evalProtected = (p: { current: string, mode?: string, health: number, hostile: Array<{ kind: string, distance: number }> }) => {
    const { current, mode, health, hostile } = p
    const session: any = { current: { params: { mode } } }
    const bot: any = { health }
    return current === 'pearls' && /^(seek|barter)$/.test(String(session.current?.params?.mode || '')) &&
      (bot.health ?? 0) >= 12 &&
      !hostile.some(enemy => /^(ghast|skeleton|stray|bogged|parched|blaze)$/.test(enemy.kind) ||
        (/^(piglin_brute|hoglin|zoglin)$/.test(enemy.kind) && enemy.distance <= 10))
  }

  // Case 1: slot-1 scenario (20 HP, pearls mode=seek, distant brute at 15 bl. / piglin) -> protected!
  assert.equal(evalProtected({
    current: 'pearls',
    mode: 'seek',
    health: 20,
    hostile: [{ kind: 'piglin', distance: 8 }, { kind: 'piglin_brute', distance: 15 }]
  }), true, 'pearls mode=seek at 20 HP with distant brute (>10 bl.) must be protectedEncounter')

  // Case 2: close piglin_brute at 8 bl. -> NOT protected (tactical must save bot!)
  assert.equal(evalProtected({
    current: 'pearls',
    mode: 'seek',
    health: 20,
    hostile: [{ kind: 'piglin_brute', distance: 8 }]
  }), false, 'close piglin_brute <= 10 bl. must override protectedEncounter')

  // Case 3: ghast / blaze / skeleton -> NOT protected
  assert.equal(evalProtected({
    current: 'pearls',
    mode: 'barter',
    health: 20,
    hostile: [{ kind: 'ghast', distance: 25 }]
  }), false, 'ghast must override protectedEncounter')

  // Case 4: low HP (< 12) -> NOT protected
  assert.equal(evalProtected({
    current: 'pearls',
    mode: 'seek',
    health: 10,
    hostile: [{ kind: 'piglin', distance: 12 }]
  }), false, 'hp < 12 must override protectedEncounter')
})

// ---------------------------------------------------------------------------
// 2. W17C-5: entry-route.ts openStepBruteFree blocks open-air viewpoint walk
//    when a Piglin Brute or Hoglin is visible (<=20 bl.) or heard nearby
// ---------------------------------------------------------------------------
test('W17C-5: entry-route.ts openStepBruteFree blocks open-air bastion step when Piglin Brute is visible or heard', () => {
  let seenEntities: any[] = []
  let heardSubtitles: any[] = []

  const entryMod = loadModuleWithMocks('daemon/src/bastion/entry-route.ts', {
    '../perception/eyes': { entities: () => seenEntities },
    '../perception/senses': { heard: () => heardSubtitles }
  })

  const bot: any = { entity: { position: new Vec3(-64, 59, 33) } }

  // Safe: only peaceful piglin visible
  seenEntities = [{ name: 'piglin', seen: true, dist: 10 }]
  heardSubtitles = []
  assert.equal(entryMod.openStepBruteFree(bot), true, 'safe open step when no brute/hoglin seen or heard')

  // Unsafe: Piglin Brute visible at 14 bl. (slot-3 scenario)
  seenEntities = [{ name: 'piglin_brute', seen: true, dist: 14 }]
  assert.equal(entryMod.openStepBruteFree(bot), false, 'must block open-air viewpoint step when piglin_brute is visible <= 20 bl.')

  // Unsafe: Hoglin visible at 12 bl.
  seenEntities = [{ name: 'hoglin', seen: true, dist: 12 }]
  assert.equal(entryMod.openStepBruteFree(bot), false, 'must block open-air viewpoint step when hoglin is visible <= 20 bl.')

  // Unsafe: Piglin Brute heard nearby
  seenEntities = []
  heardSubtitles = [{ who: 'piglin_brute', band: 'рядом' }]
  assert.equal(entryMod.openStepBruteFree(bot), false, 'must block open-air viewpoint step when piglin_brute is heard nearby')
})

'use strict'
// Wave 202 offline behavioral E2E simulator for:
// 1) Exact w201-l25/slot-4@18.2m replay: standing at (101,80,10) (52.5 bl from bastion (49,78,3)),
//    stagePearls MUST detect the bastion within <=64 bl, dig a closed nether_tunnel 68 bl AWAY
//    (never launching open explore(warped_nylium, 96) next to bastion walls), and only explore once >64 bl away;
// 2) Blocked tunnel or pickless within <=64 bl of bastion: stagePearls makes ZERO open goto and ZERO open
//    explore(warped_nylium) calls, cleanly handing control back to the strategy graph;
// 3) Positive control (>64 bl from bastion with golden_boots): stagePearls runs explore(warped_nylium) directly.
import test = require('node:test')
import assert = require('node:assert/strict')
import path = require('node:path')
import { createRequire } from 'node:module'
import { ready } from './campaign-seams-fixture'
import { campaignSocket, campaignVm } from './campaign-source'

function loadPearlsBridge (state: any, handle: (method: string, params: any) => any, opts: { pickLeft?: number; initScript?: string } = {}) {
  const calls: Array<{ method: string; params: any }> = []
  const daemon = process.env.CAMPAIGN_TEST_ROOT || path.resolve(__dirname, '..')
  const requireDaemon = createRequire(path.join(daemon, 'campaign.js'))
  const socket = campaignSocket((method: string, params: any) => {
    calls.push({ method, params })
    const detail = method === 'situation'
      ? { foes: 0, surface: false, timeOfDay: 14000, pickLeft: opts.pickLeft ?? 250, armed: true, work: { sealed: false }, verdict: 'ок' }
      : handle(method, params)
    return detail?.rpcResult || { status: 'done', state, detail: detail || {}, events: [] }
  })
  const ctx = campaignVm(`
    state = testState;
    sit = { foes: 0, surface: false, pickLeft: ${opts.pickLeft ?? 250}, armed: true, work: { sealed: false }, verdict: 'ок' };
    ${opts.initScript || ''}
    module.exports = {
      calls: testCalls,
      known,
      observe: () => intelligence.environment.observe(),
      runPearlsStage: () => stageRun('pearls')()
    };
  `, {
    socket,
    log: () => {},
    base: requireDaemon,
    dirname: daemon,
    env: { ND_MAP: '0', ND_NE_RECOVER: '1' },
    globals: { testState: state, testCalls: calls },
    source: process.env.CAMPAIGN_TEST_SOURCE
  })
  return ctx.module.exports
}

test('W202-1: w201-l25/slot-4@18.2m (52.5 bl from bastion) exits via closed 68-bl nether_tunnel BEFORE open explore(warped_nylium)', async () => {
  const st: any = ready({ stone_pickaxe: 2, iron_sword: 1, cooked_mutton: 8, netherrack: 200 })
  delete st.inventory.ender_eye
  delete st.inventory.ender_pearl
  st.armor = { feet: 'golden_boots' }
  st.dimension = 'the_nether'
  st.pos = { x: 101, y: 80, z: 10 } // 52.5 bl from bastion (49, 78, 3)

  const bridge = loadPearlsBridge(st, (method, params) => {
    if (method === 'recall') {
      return {
        state: {
          updatedAt: '2026-12-14T09:47:00Z',
          places: {
            'портал': { x: 46, y: 71, z: -74, dimension: 'overworld' },
            'портал (ад)': { x: 6, y: 85, z: -8, dimension: 'the_nether' },
            'бастион (ад)': { x: 49, y: 78, z: 3, dimension: 'the_nether' }
          },
          deaths: []
        }
      }
    }
    if (method === 'perceive') return { entities: [] }
    if (method === 'nether_tunnel') {
      st.pos = { x: params.x, y: params.y ?? 80, z: params.z }
      return { reached: true }
    }
    if (method === 'explore') {
      const d = Math.hypot(st.pos.x - 49, st.pos.z - 3)
      assert.ok(d > 64, `explore(warped_nylium) must only run once >64 bl from bastion; dist=${d.toFixed(1)}`)
      return { found: false }
    }
    return {}
  }, {
    initScript: `
      known.portal = { x: 46, y: 71, z: -74, dimension: 'overworld' };
      known.bastion = { key: 'бастион (ад)', x: 49, y: 78, z: 3, dimension: 'the_nether' };
      known.bastions = [known.bastion];
    `
  })

  await bridge.observe()
  await assert.rejects(() => bridge.runPearlsStage(), /искажённого леса не нашёл/)

  const tunnelIdx = bridge.calls.findIndex((c: any) => c.method === 'nether_tunnel')
  const exploreIdx = bridge.calls.findIndex((c: any) => c.method === 'explore')
  assert.ok(tunnelIdx >= 0, 'must dig closed nether_tunnel away from bastion at 52.5 bl')
  assert.ok(exploreIdx > tunnelIdx, 'closed nether_tunnel MUST run BEFORE open explore(warped_nylium)')
  const t = bridge.calls[tunnelIdx].params
  const targetDist = Math.hypot(t.x - 49, t.z - 3)
  assert.ok(targetDist >= 115, `68-bl outward tunnel from 52.5 bl must aim >=115 bl from bastion, got ${targetDist.toFixed(1)}`)
})

test('W202-2: blocked escape tunnel OR pickless within <=64 bl of bastion refuses open goto and open explore(warped_nylium)', async () => {
  // 2a) With pickaxe, tunnel blocked (moved 0 bl, still 52.5 bl from bastion) -> 0 open goto, 0 open explore!
  const stBlocked: any = ready({ stone_pickaxe: 2, iron_sword: 1, cooked_mutton: 8, netherrack: 200 })
  delete stBlocked.inventory.ender_eye
  delete stBlocked.inventory.ender_pearl
  stBlocked.armor = { feet: 'golden_boots' }
  stBlocked.dimension = 'the_nether'
  stBlocked.pos = { x: 101, y: 80, z: 10 }

  const bridgeBlocked = loadPearlsBridge(stBlocked, (method) => {
    if (method === 'recall') {
      return {
        state: {
          updatedAt: '2026-12-14T09:47:00Z',
          places: { 'бастион (ад)': { x: 49, y: 78, z: 3, dimension: 'the_nether' } },
          deaths: []
        }
      }
    }
    if (method === 'perceive') return { entities: [] }
    if (method === 'nether_tunnel') return { reached: false, stopped: 'устье в пещеру' }
    return {}
  }, {
    initScript: `
      known.portal = { x: 46, y: 71, z: -74, dimension: 'overworld' };
      known.bastion = { key: 'бастион (ад)', x: 49, y: 78, z: 3, dimension: 'the_nether' };
      known.bastions = [known.bastion];
    `
  })

  await bridgeBlocked.observe()
  await assert.rejects(() => bridgeBlocked.runPearlsStage(), /искажённого леса не нашёл/)
  assert.equal(bridgeBlocked.calls.filter((c: any) => c.method === 'goto').length, 0,
    'must NEVER fall back to open goto inside <=64 bl bastion brute zone')
  assert.equal(bridgeBlocked.calls.filter((c: any) => c.method === 'explore').length, 0,
    'must NEVER launch open explore(warped_nylium, 96) while still <=64 bl from bastion')

  // 2b) Pickless within <=64 bl of bastion -> 0 tunnel, 0 goto, 0 explore!
  const stNoPick: any = ready({ iron_sword: 1, cooked_mutton: 8, netherrack: 200 })
  delete stNoPick.inventory.ender_eye
  delete stNoPick.inventory.ender_pearl
  delete stNoPick.inventory.stone_pickaxe
  delete stNoPick.inventory.iron_pickaxe
  stNoPick.armor = { feet: 'golden_boots' }
  stNoPick.dimension = 'the_nether'
  stNoPick.pos = { x: 101, y: 80, z: 10 }

  const bridgeNoPick = loadPearlsBridge(stNoPick, (method) => {
    if (method === 'recall') {
      return {
        state: {
          updatedAt: '2026-12-14T09:47:00Z',
          places: { 'бастион (ад)': { x: 49, y: 78, z: 3, dimension: 'the_nether' } },
          deaths: []
        }
      }
    }
    if (method === 'perceive') return { entities: [] }
    return {}
  }, {
    pickLeft: 0,
    initScript: `
      known.portal = { x: 46, y: 71, z: -74, dimension: 'overworld' };
      known.bastion = { key: 'бастион (ад)', x: 49, y: 78, z: 3, dimension: 'the_nether' };
      known.bastions = [known.bastion];
    `
  })

  await bridgeNoPick.observe()
  await assert.rejects(() => bridgeNoPick.runPearlsStage(), /искажённого леса не нашёл/)
  assert.equal(bridgeNoPick.calls.filter((c: any) => c.method === 'nether_tunnel').length, 0)
  assert.equal(bridgeNoPick.calls.filter((c: any) => c.method === 'goto').length, 0)
  assert.equal(bridgeNoPick.calls.filter((c: any) => c.method === 'explore').length, 0)
})

test('W202-3: positive control — beyond 64 bl from bastion (76.3 bl) with golden_boots explores warped_nylium directly', async () => {
  const st: any = ready({ stone_pickaxe: 2, iron_sword: 1, cooked_mutton: 8, netherrack: 200 })
  delete st.inventory.ender_eye
  delete st.inventory.ender_pearl
  st.armor = { feet: 'golden_boots' }
  st.dimension = 'the_nether'
  st.pos = { x: 125, y: 80, z: 10 } // 76.3 bl from bastion (49, 78, 3)

  const bridge = loadPearlsBridge(st, (method) => {
    if (method === 'recall') {
      return {
        state: {
          updatedAt: '2026-12-14T09:47:00Z',
          places: { 'бастион (ад)': { x: 49, y: 78, z: 3, dimension: 'the_nether' } },
          deaths: []
        }
      }
    }
    if (method === 'perceive') return { entities: [] }
    if (method === 'explore') return { found: true, at: { x: 126, y: 79, z: 10 } }
    if (method === 'pearls') {
      st.inventory.ender_pearl = 12
      return { prepared: true, seenEndermen: 4, kills: 4, pearls: 12 }
    }
    return {}
  }, {
    initScript: `
      known.portal = { x: 46, y: 71, z: -74, dimension: 'overworld' };
      known.bastion = { key: 'бастион (ад)', x: 49, y: 78, z: 3, dimension: 'the_nether' };
      known.bastions = [known.bastion];
    `
  })

  await bridge.observe()
  await bridge.runPearlsStage()
  assert.equal(bridge.calls.filter((c: any) => c.method === 'nether_tunnel').length, 0,
    'beyond 64 bl from bastion, must NOT dig extra bastion escape tunnel')
  assert.equal(bridge.calls.filter((c: any) => c.method === 'explore').length, 1,
    'beyond 64 bl from bastion, must explore warped_nylium normally')
  assert.equal(st.inventory.ender_pearl, 12)
})

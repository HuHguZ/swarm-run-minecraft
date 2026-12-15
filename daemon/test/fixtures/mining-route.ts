import { Vec3 } from 'vec3'
import { loadModuleWithMocks } from './load-module'

/** Drive the exported route on a solid template. Each caller supplies the path planner and its execution results. */
export function miningRoute (options: {
  mobs?: (bot: any, kind: string) => any[]
  seesMob?: () => boolean
  now?: () => number
  dig?: number
  closedBore?: (session: any, ctl: any, aim: any, opts: any) => Promise<any>
} = {}) {
  const now = options.now ?? (() => 100000)
  return loadModuleWithMocks(require.resolve('../../src/bastion/sealed-gold/route'), {
    '../../nether-cover': { blind: () => true, closedBore: options.closedBore ?? (async () => ({ ok: false })) },
    '../template-view': { piecesOf: () => [], templateView: () => ({ cls: () => 1, dig: () => options.dig ?? 1, forget () {} }) },
    '../take-gold-block': { Vec3, log () {}, sleep: async () => {}, xyz: p => p,
      gameClock: { now, wall: { now } }, angerSet: () => [],
      mobs: options.mobs ?? (() => []), seesMob: options.seesMob ?? (() => false) },
    '../booth-trade': { walkUnlessBrute: async () => ({ ok: true }) },
    '../defense': { sealBody: async () => {}, hunker: async () => false, burrow: async () => ({ ok: false }) },
    './state': { routeRetryAt: (ms: number) => now() + ms }
  }).sgRoute
}

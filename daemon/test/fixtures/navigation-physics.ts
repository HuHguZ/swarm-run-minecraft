import { Vec3 } from 'vec3'
import type { MineflayerDriverBot, MineflayerItemLike } from '../../src/nav'

export function createMockBot (
  worldFn: (x: number, y: number, z: number) => string | null,
  start: { x: number; y: number; z: number },
  items: MineflayerItemLike[] = []
) {
  const overrides = new Map<string, string | null>()
  const pos = new Vec3(start.x + 0.5, start.y, start.z + 0.5)
  const controls: Record<string, boolean> = {}
  const actions: string[] = []
  let lookTarget: Vec3 | null = null
  let clearedCount = 0
  let heldItem: MineflayerItemLike | null = null
  let nowMs = 1000

  const blockName = (x: number, y: number, z: number): string | null => {
    const k = `${x},${y},${z}`
    return overrides.has(k) ? overrides.get(k)! : worldFn(x, y, z)
  }

  const bot: MineflayerDriverBot = {
    entity: { position: pos, onGround: true, isInWater: false },
    inventory: { items: () => items },
    get heldItem () { return heldItem },
    blockAt (v: Vec3) {
      const name = blockName(Math.floor(v.x), Math.floor(v.y), Math.floor(v.z))
      if (name === null) return null
      const empty = name === 'air' || name === 'water' || name === 'lava' || name === 'fire'
      return { name, boundingBox: empty ? 'empty' : 'block', position: v.floored(), shapes: empty ? [] : [[0, 0, 0, 1, 1, 1]] }
    },
    setControlState (c: string, s: boolean) {
      controls[c] = s
      if (s) actions.push(`ctrl:${c}`)
    },
    clearControlStates () {
      for (const k of Object.keys(controls)) controls[k] = false
      clearedCount++
    },
    async lookAt (pt: Vec3) { lookTarget = pt },
    async equip (item: MineflayerItemLike) {
      heldItem = item
      actions.push(`equip:${item.name}`)
    },
    async dig (block: any) {
      const p = block.position as Vec3
      overrides.set(`${p.x},${p.y},${p.z}`, 'air')
      actions.push(`dig:${p.x},${p.y},${p.z}`)
    },
    async placeBlock (ref: any, face: Vec3) {
      const p = (ref.position as Vec3).plus(face)
      overrides.set(`${p.x},${p.y},${p.z}`, heldItem?.name || 'cobblestone')
      actions.push(`place:${p.x},${p.y},${p.z}`)
    },
    async _placeBlockWithOptions (ref, face) {
      await this.placeBlock(ref, face)
    }
  }

  // Deterministic instant tick simulator moving bot toward lookTarget when forward/jump is active
  const sleep = async (ms: number) => {
    nowMs += ms
    if (controls.jump && !controls.forward) {
      pos.y = Math.floor(pos.y) + 1
    } else if (lookTarget && controls.forward) {
      pos.x = lookTarget.x
      pos.y = lookTarget.y
      pos.z = lookTarget.z
    }
  }

  return {
    bot,
    actions,
    controls,
    get clearedCount () { return clearedCount },
    now: () => nowMs,
    sleep,
    setBlock: (x: number, y: number, z: number, name: string | null) => overrides.set(`${x},${y},${z}`, name)
  }
}

export function nativeWorld (bot: MineflayerDriverBot) {
  const registry = (require('prismarine-registry') as typeof import('prismarine-registry'))('1.21.11')
  const Block = (require('prismarine-block') as typeof import('prismarine-block'))(registry)
  const sample = bot.blockAt
  const world = { getBlock(p: Vec3) {
    const name = sample(p)!.name!
    const b = Block.fromStateId(registry.blocksByName[name].defaultState, 0)
    b.position = p.floored()
    return b
  } }
  bot.blockAt = world.getBlock
  return { world, registry }
}

export function nativeBody (sim: ReturnType<typeof createMockBot>) {
  const native = (require('../../src/tick-plugins') as typeof import('../../src/tick-plugins')).getPhysics()
  const { bot, controls } = sim
  const { registry, world } = nativeWorld(bot)
  Object.assign(controls, { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false })
  const body = Object.assign(bot.entity!, {
    velocity: new Vec3(0, 0, 0), height: 1.8, yaw: 0, pitch: 0, effects: {}, attributes: {}
  })
  Object.assign(bot, { version: '1.21.11', registry, health: 20, food: 20, jumpTicks: 0, jumpQueued: false })
  Object.assign(bot.inventory!, { slots: [] })
  bot.look = async yaw => { body.yaw = yaw }
  bot.lookAt = async p => { body.yaw = Math.atan2(body.position.x - p.x, body.position.z - p.z) }
  const physics = native.Physics(registry, world)
  let ticks = 0
  const sleep = async (ms: number) => {
    for (let i = 0; i < ms; i += 50) {
      physics.simulatePlayer(new native.PlayerState(bot, controls), world).apply(bot)
      ticks++
    }
  }
  return { body, sleep, now: () => ticks * 50 }
}

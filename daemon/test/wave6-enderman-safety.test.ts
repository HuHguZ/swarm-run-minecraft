'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import { endermanEyeCone, avoidEndermanStare } from '../src/combat'
import { candidates, threatLevel, type TacticalState } from '../src/tactics/state'
import { TacticalGraph } from '../src/tactics/graph'
import { observeTactics, findTwoHighOverhang, canopyNeededBlocks } from '../src/tactics/minecraft/observe'
import { TacticalSystem, buildEndermanCanopy } from '../src/tactics/minecraft/system'

const registry = (require('minecraft-data') as typeof import('minecraft-data'))('1.21.11')
const creepyIdx: number = registry.entitiesByName.enderman.metadataKeys.indexOf('creepy')

function makeBlock (name: string, pos: Vec3) {
  const empty = /^(air|cave_air|void_air|water|lava|fire)$/.test(name)
  return {
    name,
    type: empty ? 0 : (registry.blocksByName[name]?.id ?? 1),
    stateId: empty ? 0 : (registry.blocksByName[name]?.defaultState ?? 1),
    position: pos.clone(),
    boundingBox: empty ? 'empty' : 'block',
    shapes: empty ? [] : [[0, 0, 0, 1, 1, 1]],
    diggable: name !== 'bedrock',
    hardness: name === 'dirt' ? 0.5 : 1.5
  }
}

function makeCaveBot (opts: {
  pos?: Vec3
  dimension?: string
  items?: Array<{ name: string; count: number; type?: number }>
  blocks?: Map<string, string>
  entities?: Record<number, any>
  health?: number
} = {}) {
  const pos = opts.pos ?? new Vec3(0.5, 27, 0.5)
  const blockMap = opts.blocks ?? new Map<string, string>()
  const invItems = (opts.items ?? []).map(it => ({
    ...it,
    type: it.type ?? registry.itemsByName[it.name]?.id ?? 1
  }))
  const bot: any = new EventEmitter()
  bot.version = '1.21.11'
  bot.registry = registry
  bot.health = opts.health ?? 20
  bot.food = 20
  bot.oxygenLevel = 20
  bot.game = { dimension: opts.dimension ?? 'overworld', gameMode: 'survival', minY: -64, height: 384 }
  bot.entity = {
    id: 1,
    position: pos.clone(),
    velocity: new Vec3(0, 0, 0),
    height: 1.8,
    width: 0.6,
    eyeHeight: 1.62,
    onGround: true,
    yaw: 0,
    pitch: 0,
    metadata: [],
    effects: {}
  }
  bot.entities = { ...(opts.entities ?? {}) }
  bot.heldItem = invItems[0] ?? null
  bot.inventory = {
    slots: [],
    items: () => invItems
  }
  bot.equip = async (item: any) => { bot.heldItem = item }
  bot.look = async (yaw: number, pitch: number) => { bot.entity.yaw = yaw; bot.entity.pitch = pitch }
  bot.lookAt = async () => {}
  bot.clearControlStates = () => {}
  bot.setControlState = () => {}
  bot.pathfinder = { setGoal: () => {} }
  bot.blockAt = (p: Vec3) => {
    const q = p.floored()
    const key = `${q.x},${q.y},${q.z}`
    const override = blockMap.get(key)
    if (override) return makeBlock(override, q)
    return makeBlock(q.y < 27 ? 'stone' : 'air', q)
  }
  bot.placeBlock = async (ref: any, face: Vec3) => {
    const target = ref.position.plus(face).floored()
    blockMap.set(`${target.x},${target.y},${target.z}`, bot.heldItem?.name || 'cobblestone')
  }
  return { bot, blockMap }
}

function makeEnderman (id: number, pos: Vec3, creepy: boolean) {
  const metadata: any[] = []
  if (creepyIdx >= 0) metadata[creepyIdx] = creepy
  return {
    id,
    name: 'enderman',
    type: 'hostile',
    position: pos,
    height: 2.9,
    width: 0.6,
    metadata,
    equipment: [],
    isValid: true
  }
}

test('W6-3a: endermanEyeCone and avoidEndermanStare deflect combat aim away from neutral Enderman eyes', () => {
  const zombie = { id: 10, name: 'zombie', position: new Vec3(0.5, 27, -2.5), height: 1.95, width: 0.6, metadata: [], isValid: true }
  const neutralEnderman = makeEnderman(11, new Vec3(0.5, 27, -8.5), false)
  const { bot } = makeCaveBot({ entities: { 10: zombie, 11: neutralEnderman } })

  const eye = bot.entity.position.offset(0, 1.62, 0)
  const zombieHead = zombie.position.offset(0, zombie.height * 0.85, 0)
  const dirToHead = { x: zombieHead.x - eye.x, y: zombieHead.y - eye.y, z: zombieHead.z - eye.z }

  // Aiming at Zombie head passes through the neutral Enderman's ±12° eye cone (y + 2.55).
  assert.equal(endermanEyeCone(bot, dirToHead, zombie), neutralEnderman)

  // avoidEndermanStare drops the aim point to Zombie's lower body, clearing the Enderman eye cone.
  const safeAim = avoidEndermanStare(bot, zombieHead, zombie)
  assert.ok(safeAim.y < zombieHead.y, 'aim point must be lowered below head')
  const safeDir = { x: safeAim.x - eye.x, y: safeAim.y - eye.y, z: safeAim.z - eye.z }
  assert.equal(endermanEyeCone(bot, safeDir, zombie), null, 'lowered aim must stay outside Enderman eye cone')

  // Intentional Enderman fight does not deflect aim.
  assert.equal(endermanEyeCone(bot, dirToHead, neutralEnderman), null)
  assert.equal(avoidEndermanStare(bot, zombieHead, neutralEnderman), zombieHead)

  // Already-aggroed (creepy) Enderman is skipped by stare-prevention.
  neutralEnderman.metadata[creepyIdx] = true
  assert.equal(endermanEyeCone(bot, dirToHead, zombie), null)
})

test('W6-3b: observeTactics promotes visible creepy Enderman and activates EndermanCanopy only when uncovered and actionable', () => {
  const blocks = new Map<string, string>([
    ['1,27,0', 'stone'],
    ['1,28,0', 'stone'],
    ['1,29,0', 'stone']
  ])
  const angryEnderman = makeEnderman(20, new Vec3(0.5, 27, -6.5), true)
  const { bot } = makeCaveBot({
    blocks,
    items: [{ name: 'cobblestone', count: 8 }, { name: 'iron_sword', count: 1 }],
    entities: { 20: angryEnderman }
  })
  const session: any = { bot, mcData: registry, current: null, reflex: null, bus: { emit: () => {} }, tempo: null }

  assert.equal(canopyNeededBlocks(bot, new Vec3(0, 27, 0)), 1)
  const state = observeTactics(session)!
  assert.ok(state.enemies.some(e => e.kind === 'enderman' && e.threatening), 'visible creepy Enderman promoted into threatening enemies')
  assert.equal(state.endermanExposed, true)
  assert.equal(threatLevel(state), 3)
  const ranked = candidates(state)
  assert.equal(ranked[0]?.id, 'EndermanCanopy')
  assert.equal(ranked[0]?.score, 162)
  assert.equal(new TacticalGraph().canTransition('Fight', 'EndermanCanopy', state), true)

  // Once under a 2-high ceiling (0, 29, 0 solid), endermanExposed clears immediately.
  blocks.set('0,29,0', 'cobblestone')
  const covered = observeTactics(session)!
  assert.equal(covered.endermanExposed, false)

  // Flat open ground with 0 blocks and no adjacent overhang stays false (preserves enderman-shelter-tactics.test.ts).
  const flat = makeCaveBot({ items: [], entities: { 20: angryEnderman } })
  const flatState = observeTactics({ bot: flat.bot, mcData: registry, current: null, reflex: null, bus: { emit: () => {} }, tempo: null })!
  assert.equal(flatState.endermanExposed, false)

  // In the_end (dragon fight), EndermanCanopy stays off.
  const endDim = makeCaveBot({ dimension: 'the_end', blocks: new Map([['1,29,0', 'end_stone']]), items: [{ name: 'cobblestone', count: 8 }], entities: { 20: angryEnderman } })
  const endState = observeTactics({ bot: endDim.bot, mcData: registry, current: null, reflex: null, bus: { emit: () => {} }, tempo: null })!
  assert.equal(endState.endermanExposed, false)

  // Protected boat encounter during pearls stays off.
  blocks.delete('0,29,0')
  bot.entities[21] = { id: 21, name: 'oak_boat', position: new Vec3(0.5, 27, -6.5) }
  bot._ndEndermanBoatEncounter = { targetId: 20, boatId: 21, expiresAt: Date.now() + 10000, safe: () => true }
  const boatState = observeTactics({ ...session, current: { name: 'pearls', target: '#20' } })!
  assert.equal(boatState.endermanExposed, false)
})

test('W6-3b: TacticalSystem preempts Zombie fight for EndermanCanopy, but yields to intentional Enderman fight', async () => {
  const { bot } = makeCaveBot({ items: [{ name: 'cobblestone', count: 8 }] })
  const chosen: string[] = []
  const mkCtl = () => ({ aborted: false, onAbort: [] as Array<() => void>, abort () { this.aborted = true; for (const fn of this.onAbort) fn() } })

  const state: TacticalState = {
    dimension: 'overworld',
    at: 2000,
    health: 20,
    food: 20,
    armor: 10,
    weapon: true,
    shield: true,
    enemies: [
      { id: 10, kind: 'zombie', distance: 2.2, player: false, threatening: true, hit: 2 },
      { id: 20, kind: 'enderman', distance: 5.5, player: false, threatening: true, hit: 4.5 }
    ],
    incomingProjectiles: 0,
    burning: false,
    lava: false,
    fireResistance: false,
    explosion: false,
    dangerousFall: false,
    emergencyController: false,
    inWater: false,
    endermanExposed: true,
    cover: false,
    portal: false,
    escapeRoute: true,
    blocks: 8,
    water: false,
    edible: true,
    canFight: true,
    contact: true,
    shelter: 'BlockOff',
    protectedEncounter: false
  }

  // Case 1: Active Zombie fight MUST be preempted by EndermanCanopy (Slot 4 regression).
  const zombieCtl = mkCtl()
  const session1: any = {
    bot,
    bus: new EventEmitter(),
    cfg: { lowHealth: 8 },
    reflex: null,
    current: { name: 'fight', target: 'zombie', params: { target: 'zombie' }, ctl: zombieCtl }
  }
  const sys1 = new TacticalSystem(session1, {
    observe: () => state,
    record: () => {},
    execute: async (action) => { chosen.push(action.id); return { ok: true, how: 'roof_cap', placed: 1 } }
  })
  sys1.attach(bot)
  sys1.update(true)
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.deepEqual(chosen, ['EndermanCanopy'])
  assert.equal(zombieCtl.aborted, true, 'Zombie fight must yield when exposed to an aggroed Enderman')
  sys1.detach()

  // Case 2: Intentional Enderman fight keeps activeThreatResponse ownership.
  chosen.length = 0
  const endermanCtl = mkCtl()
  const session2: any = {
    bot,
    bus: new EventEmitter(),
    cfg: { lowHealth: 8 },
    reflex: null,
    current: { name: 'fight', target: 'enderman', params: { target: 'enderman' }, ctl: endermanCtl }
  }
  const sys2 = new TacticalSystem(session2, {
    observe: () => state,
    record: () => {},
    execute: async (action) => { chosen.push(action.id); return { ok: true } }
  })
  sys2.attach(bot)
  sys2.update(true)
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.deepEqual(chosen, [])
  assert.equal(endermanCtl.aborted, false, 'Intentional Enderman fight must not be preempted')
  sys2.detach()
})

test('W6-3b: buildEndermanCanopy sprints under an adjacent 2-high overhang without spending blocks', async () => {
  const blocks = new Map<string, string>([
    ['0,29,-2', 'stone']
  ])
  const { bot } = makeCaveBot({ blocks })
  const overhang = findTwoHighOverhang(bot, new Vec3(0, 27, 0))
  assert.ok(overhang && overhang.equals(new Vec3(0, 27, -2)), 'must locate 2-high overhang at (0, 27, -2)')

  bot.setControlState = (key: string, val: boolean) => {
    if (key === 'forward' && val) {
      bot.entity.position = new Vec3(0.5, 27, -1.5)
    }
  }
  const ctl = { aborted: false, onAbort: [] as Array<() => void>, abort () { this.aborted = true } }
  const res = await buildEndermanCanopy(bot, ctl)
  assert.equal(res.ok, true)
  assert.equal(res.how, 'overhang')
  assert.equal(res.placed, 0)
})

test('W6-3b: buildEndermanCanopy places a 1-block steady roof cap at (0, y+2, 0) against an adjacent cave wall', async () => {
  const blocks = new Map<string, string>([
    ['1,27,0', 'stone'],
    ['1,28,0', 'stone'],
    ['1,29,0', 'stone']
  ])
  const { bot, blockMap } = makeCaveBot({
    blocks,
    items: [{ name: 'cobblestone', count: 6 }]
  })
  assert.equal(findTwoHighOverhang(bot, new Vec3(0, 27, 0)), null, 'no free overhang exists')

  const ctl = { aborted: false, onAbort: [] as Array<() => void>, abort () { this.aborted = true } }
  const res = await buildEndermanCanopy(bot, ctl)
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(res.how, 'roof_cap')
  assert.equal(res.placed, 1)
  assert.equal(blockMap.get('0,29,0'), 'cobblestone')
})

'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import { candidates, type TacticalState } from '../src/tactics/state'
import { TacticalArbiter } from '../src/tactics/arbiter'
import { shoveCloseFoe } from '../src/survival/refuge-body'

const registry = (require('minecraft-data') as typeof import('minecraft-data'))('1.21.11')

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
    hardness: 1.5
  }
}

function makeBot (opts: {
  pos?: Vec3
  health?: number
  food?: number
  items?: Array<{ name: string; count: number; type?: number }>
  heldIdx?: number
  blockFn?: (q: Vec3) => string
} = {}) {
  const pos = opts.pos ?? new Vec3(162.5, 40, 9.5)
  const invItems = (opts.items ?? []).map(it => ({
    ...it,
    type: it.type ?? registry.itemsByName[it.name]?.id ?? 1
  }))
  const bot: any = new EventEmitter()
  bot.version = '1.21.11'
  bot.registry = registry
  bot.health = opts.health ?? 4
  bot.food = opts.food ?? 10
  bot.game = { dimension: 'overworld', gameMode: 'survival', minY: -64, height: 384 }
  bot.entity = {
    id: 1,
    position: pos.clone(),
    velocity: new Vec3(0, 0, 0),
    height: 1.8,
    width: 0.6,
    eyeHeight: 1.62,
    onGround: true,
    isInWater: false,
    yaw: 0,
    pitch: 0,
    metadata: [],
    effects: {}
  }
  bot.entities = {}
  bot.heldItem = invItems[opts.heldIdx ?? 0] ?? null
  bot.inventory = { slots: [], items: () => invItems }
  bot.equip = async (item: any) => { bot.heldItem = item }
  bot.lookAt = async () => {}
  bot.attack = () => {}
  bot.setControlState = () => {}
  bot.blockAt = (p: Vec3) => {
    const q = p.floored()
    if (opts.blockFn) return makeBlock(opts.blockFn(q), q)
    return makeBlock(q.y < 40 ? 'stone' : 'air', q)
  }
  return bot
}

function slot3State (over: Partial<TacticalState> = {}): TacticalState {
  return {
    dimension: 'overworld',
    at: 2000,
    health: 4,
    food: 8,
    armor: 0,
    weapon: true,
    shield: false,
    enemies: [
      { id: 3334, kind: 'zombie', distance: 1.0, player: false, threatening: true, hit: 3 },
      { id: 3153, kind: 'spider', distance: 12.3, player: false, threatening: true, hit: 2 }
    ],
    incomingProjectiles: 0,
    burning: false,
    lava: false,
    fireResistance: false,
    explosion: false,
    dangerousFall: false,
    emergencyController: false,
    inWater: false,
    cover: false,
    portal: false,
    escapeRoute: true,
    escapeExhausted: true,
    blocks: 198,
    water: false,
    edible: false,
    canFight: false,
    contact: true,
    shelter: 'BlockOff',
    buildCostHp: 6,
    protectedEncounter: false,
    ...over
  }
}

test('W10-3: BlockOff pays lethal buildCostHp even when escapeExhausted=true (Slot 3 hp=4 + Zombie at d=1)', () => {
  const prev = process.env.ND_OW_DEATH_MELEE
  process.env.ND_OW_DEATH_MELEE = '1'
  try {
    // Exact Slot 3 state: hp=4, Zombie at d=1 (buildCostHp=6 > hp), escapeExhausted=true, armed with stone_sword.
    const choices = candidates(slot3State())
    const box = choices.find(c => c.id === 'BlockOff')
    assert.equal(box?.score ?? 0, 0, 'lethal BlockOff (buildCostHp=6 at hp=4) must drop to 0 even when escapeExhausted=true')
    assert.notEqual(choices[0]?.id, 'BlockOff', 'must NOT pick lethal BlockOff over LastStand/Flee')

    // In a physical dead-end (!escapeRoute), LastStand wins cleanly over lethal BlockOff.
    const deadEnd = candidates(slot3State({ escapeRoute: false }))
    assert.equal(deadEnd[0]?.id, 'LastStand', 'dead-end with lethal BlockOff must pick LastStand')

    // Arbiter also picks LastStand / Flee, never lethal BlockOff.
    const arbiter = new TacticalArbiter()
    assert.notEqual(arbiter.decide(slot3State()).selected?.id, 'BlockOff')

    // Affordable buildCostHp (e.g. buildCostHp=2 at hp=14) keeps BlockOff viable.
    const affordable = candidates(slot3State({ health: 14, buildCostHp: 2 }))
    const affBox = affordable.find(c => c.id === 'BlockOff')
    assert.ok(affBox && affBox.score > 45, `affordable BlockOff at hp=14/cost=2 must stay viable, got ${affBox?.score}`)
  } finally {
    if (prev === undefined) delete process.env.ND_OW_DEATH_MELEE
    else process.env.ND_OW_DEATH_MELEE = prev
  }
})

test('W10-3: shoveCloseFoe equips stone_sword (never cobblestone), sprint-strikes Zombie, and skips creepers/brutes/unseen foes', async () => {
  const zombie = { id: 3334, name: 'zombie', position: new Vec3(162.5, 40, 8.1), height: 1.95, width: 0.6, isValid: true }
  const bot = makeBot({
    items: [
      { name: 'cobblestone', count: 198 },
      { name: 'stone_sword', count: 1 }
    ],
    heldIdx: 0 // holding cobblestone, exact Slot 3 failure mode
  })
  let weaponOnAttack: string | null = null
  let sprinted = false
  let sprintNow = false
  bot.setControlState = (k: string, v: boolean) => { if (k === 'sprint') sprintNow = v }
  bot.attack = () => { weaponOnAttack = bot.heldItem?.name ?? null; sprinted = sprintNow }

  const ctl = { aborted: false, onAbort: [] as Array<() => void> }
  const ok = await shoveCloseFoe(bot, zombie, ctl)
  assert.equal(ok, true)
  assert.equal(weaponOnAttack, 'stone_sword', 'must swap from cobblestone to stone_sword before attacking')
  assert.equal(sprinted, true, 'must sprint-hit for knockback when food > 6')
  assert.equal(sprintNow, false, 'must release sprint in finally')

  // Must never shove creepers or piglin_brutes.
  let extraAttacks = 0
  bot.attack = () => { extraAttacks++ }
  assert.equal(await shoveCloseFoe(bot, { ...zombie, name: 'creeper' }, ctl), false)
  assert.equal(await shoveCloseFoe(bot, { ...zombie, name: 'piglin_brute' }, ctl), false)
  assert.equal(extraAttacks, 0)

  // Honest line-of-sight: solid stone wall between bot and Zombie blocks shoveCloseFoe.
  const walledBot = makeBot({
    items: [{ name: 'stone_sword', count: 1 }],
    blockFn: (q) => q.y < 40 || (q.z === 8 && q.y >= 40 && q.y <= 42) ? 'stone' : 'air'
  })
  let wallAttacks = 0
  walledBot.attack = () => { wallAttacks++ }
  assert.equal(await shoveCloseFoe(walledBot, { ...zombie, position: new Vec3(162.5, 40, 7.2) }, ctl), false)
  assert.equal(wallAttacks, 0)
})

'use strict'
// Wave 17B Endgame P1: TacticalSystem dragonOwned & strongholdRoomResume,
// Dragon bridge creepToEdge overhang, 0-obsidian crystalWait, and bed yaw alignment.
import test = require('node:test')
import assert = require('node:assert/strict')
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import { TacticalSystem } from '../src/tactics/minecraft/system'
import { type TacticalState } from '../src/tactics/state'
import { fightBedsOnly } from '../src/dragon/pillar-run/fight-beds'
import { placeBedAt } from '../src/dragon/ts-plan'

function baseTacticalState (over: Partial<TacticalState> = {}): TacticalState {
  return {
    dimension: 'minecraft:the_end',
    at: 1000,
    health: 18,
    food: 20,
    armor: 15,
    weapon: true,
    shield: true,
    enemies: [],
    incomingProjectiles: [],
    burning: false,
    hotFloor: false,
    wither: false,
    poison: false,
    hungry: false,
    lava: false,
    lavaAhead: false,
    fireResistance: false,
    explosion: false,
    dangerousFall: false,
    emergencyController: false,
    waterEmergency: false,
    inWater: false,
    drowning: false,
    criticalAir: false,
    waterEscape: false,
    inWeb: false,
    inCloud: false,
    endermanExposed: false,
    piglinWitnesses: false,
    cover: false,
    portal: false,
    escapeRoute: true,
    blocks: 64,
    water: true,
    edible: true,
    canFight: true,
    contact: false,
    niche: false,
    netherHide: false,
    ghastEdge: false,
    shelter: null,
    protectedEncounter: true,
    embedded: false,
    airborne: false,
    aerialCombat: false,
    flightEscape: false,
    pearlEscape: false,
    fireResistancePotion: false,
    lavaClimb: false,
    lavaEscapePending: false,
    webBoatEscape: false,
    boatLavaHop: false,
    ...over
  } as TacticalState
}

function makeMockSession (intentName: string, params: Record<string, any> = {}, dim = 'minecraft:the_end') {
  let aborted = false
  const ctl: any = {
    get aborted () { return aborted },
    abort () { aborted = true },
    onAbort: [] as Array<() => void>,
    interruptedBy: null
  }
  const bot: any = Object.assign(new EventEmitter(), {
    entity: { id: 1, position: new Vec3(0, 64, 0), onGround: true, yaw: 0, pitch: 0 },
    game: { dimension: dim },
    health: 18,
    food: 20,
    entities: {},
    inventory: { items: () => [], slots: [] },
    blockAt: () => ({ name: 'end_stone', boundingBox: 'block' }),
    clearControlStates () {},
    setControlState () {},
    _client: new EventEmitter()
  })
  const session: any = {
    bot,
    bus: new EventEmitter(),
    current: { name: intentName, params, ctl },
    cfg: { lowHealth: 8 },
    replanRevision: 0
  }
  return { session, bot, ctl }
}

test('W17B-D1: TacticalSystem dragonOwned never interrupts dragon in the_end for inCloud/dangerousFall/explosion/enderman', () => {
  const { session, bot, ctl } = makeMockSession('dragon', {}, 'minecraft:the_end')
  let currentState = baseTacticalState({ inCloud: true })
  let executed = 0
  const sys = new TacticalSystem(session, {
    observe: () => currentState,
    execute: async () => { executed++; return { ok: true } },
    record: () => {}
  })
  sys.attach(bot)
  try {
    // 1) Dragon's Breath cloud (Level 3) -> dragon's own cloudReflex owns it
    sys.update(true)
    assert.equal(ctl.aborted, false, 'inCloud must not abort dragon')
    assert.equal(executed, 0)

    // 2) Dragon knockback fall (Level 4 dangerousFall) -> dragon's own fallGuard owns it
    currentState = baseTacticalState({ dangerousFall: true, airborne: true })
    sys.update(true)
    assert.equal(ctl.aborted, false, 'dangerousFall must not abort dragon')
    assert.equal(executed, 0)

    // 3) Own bed blast (explosion) + enderman hit (contact) -> dragon owns it
    currentState = baseTacticalState({
      explosion: true,
      contact: true,
      health: 10,
      enemies: [{ id: 9, kind: 'enderman', distance: 3, player: false, threatening: true, hit: 4 }]
    })
    sys.update(true)
    assert.equal(ctl.aborted, false, 'bed explosion / enderman hit must not abort dragon')
    assert.equal(executed, 0)

    // 4) Embedded suffocation -> TacticalSystem MUST still intervene to free the bot!
    currentState = baseTacticalState({ embedded: true })
    sys.update(true)
    assert.equal(ctl.aborted, true, 'embedded suffocation must still yield to TacticalSystem')
  } finally {
    sys.detach()
  }
})

test('W17B-D2: TacticalSystem strongholdRoomResume runs Fight/Shield without aborting stronghold mode=room at hp>=12', async () => {
  const { session, bot, ctl } = makeMockSession('stronghold', { mode: 'room' }, 'minecraft:overworld')
  bot.entities[42] = { id: 42, name: 'skeleton', isValid: true, position: new Vec3(4, 64, 0) }
  let currentState = baseTacticalState({
    dimension: 'minecraft:overworld',
    protectedEncounter: false,
    health: 18,
    contact: true,
    enemies: [{ id: 42, kind: 'skeleton', distance: 4, player: false, threatening: true, hit: 3 }]
  })
  const ran: string[] = []
  const sys = new TacticalSystem(session, {
    observe: () => currentState,
    execute: async (action) => { ran.push(action.id); return { killed: true } },
    record: () => {}
  })
  sys.attach(bot)
  try {
    sys.update(true)
    await sys.waitForRelease()
    assert.ok(ran.length >= 1, `expected TacticalSystem to run defense action, got ${JSON.stringify(ran)}`)
    assert.equal(ctl.aborted, false, 'healthy stronghold mode=room Fight/Shield must NOT abort FindStronghold')
    assert.equal(sys.snapshot().requireObservation, false, 'non-substantive room defense must not force replan/pause')

    // At low health (<12) or creeper explosion, TacticalSystem MUST abort stronghold to save the bot!
    currentState = baseTacticalState({
      dimension: 'minecraft:overworld',
      protectedEncounter: false,
      health: 18,
      explosion: true,
      blast: 'charged_creeper'
    })
    sys.update(true)
    assert.equal(ctl.aborted, true, 'creeper explosion must still abort stronghold mode=room')
  } finally {
    sys.detach()
  }
})

test('W17B-D3: fightBedsOnly shoots crystals via crystalWait when 0 obsidian (stationPending=false, campaign2)', async () => {
  const crystalsMod = require('../src/dragon/pillar-run/crystals')
  const origCrystalWait = crystalsMod.crystalWait
  let waitCalls = 0
  try {
    crystalsMod.crystalWait = async () => { waitCalls++; return true }
    const bot: any = {
      entity: { position: new Vec3(15.5, 64, 0) },
      food: 20,
      health: 20,
      entities: {},
      inventory: {
        items: () => [
          { name: 'red_bed', count: 6 },
          { name: 'bow', count: 1 },
          { name: 'arrow', count: 64 },
          { name: 'iron_sword', count: 1 }
        ]
      },
      blockAt: () => ({ name: 'end_stone', boundingBox: 'block' })
    }
    const fx: any = {
      session: { bot },
      ctl: { bedsOnly: true, pillarMode: false, pillar: null },
      rep: { dragon: {} },
      stats: { dodges: {} },
      bot,
      track: {},
      d: { id: 1, position: new Vec3(40, 90, 0) },
      lastShot: 0
    }
    const t: any = {
      ph: 0, // HOLDING
      hp: 200,
      parts: { bodyC: new Vec3(40, 90, 0) },
      holdOut: false,
      me: bot.entity.position,
      window: false,
      perched: false
    }
    const turn = await fightBedsOnly(fx, t)
    assert.equal(turn, 'next')
    assert.equal(waitCalls, 1, '0-obsidian bed fight with bow+arrows must invoke crystalWait between perches')
  } finally {
    crystalsMod.crystalWait = origCrystalWait
  }
})

test('W17B-D4: placeBedAt aligns yaw from F->H and uses _placeBlockWithOptions forceLook=ignore', async () => {
  const pickMod = require('../src/pick')
  const origFaceAim = pickMod.faceAim
  try {
    pickMod.faceAim = (_bot: any, pos: Vec3) => pos.offset(0.5, 1, 0.5)
    let lookedYaw: number | null = null
    let usedForceLook: any = null
    const placed = new Map<string, string>()
    const F = new Vec3(2, 64, 0)
    const H = new Vec3(3, 64, 0) // +X direction -> wantYaw = atan2(-1, 0) = -PI/2
    const bot: any = {
      // Bot standing slightly off-axis (z = 0.8), where bot.lookAt(F) would point toward -Z instead of +X!
      entity: { position: new Vec3(0.5, 64, 0.8), yaw: 0, pitch: 0 },
      heldItem: { name: 'red_bed' },
      inventory: { items: () => [{ name: 'red_bed', count: 4 }] },
      equip: async (it: any) => { bot.heldItem = it },
      look: async (yaw: number) => { lookedYaw = yaw; bot.entity.yaw = yaw },
      once: (_ev: string, fn: () => void) => setImmediate(fn),
      blockAt: (p: Vec3) => {
        if (p.y === 63) return { name: 'end_stone', boundingBox: 'block', position: p.clone() }
        const k = `${p.x},${p.y},${p.z}`
        return { name: placed.get(k) || 'air', boundingBox: placed.has(k) ? 'block' : 'empty', position: p.clone() }
      },
      _placeBlockWithOptions: async (_ref: any, _face: any, opts: any) => {
        usedForceLook = opts.forceLook
        // Simulate Minecraft bed orientation from player yaw: -PI/2 faces +X
        const dirX = Math.round(-Math.sin(bot.entity.yaw))
        const dirZ = Math.round(-Math.cos(bot.entity.yaw))
        placed.set(`${F.x},${F.y},${F.z}`, 'red_bed')
        placed.set(`${F.x + dirX},${F.y},${F.z + dirZ}`, 'red_bed')
      }
    }
    const r = await placeBedAt(bot, F, H, 64)
    assert.equal(r.ok, true, `expected bed to land on F and H, got ${JSON.stringify(r)}`)
    assert.equal(usedForceLook, 'ignore', 'must preserve explicit bed-facing yaw via forceLook: ignore')
    assert.ok(lookedYaw !== null && Math.abs(lookedYaw - (-Math.PI / 2)) < 1e-6, `expected yaw=-PI/2 (+X), got ${lookedYaw}`)
  } finally {
    pickMod.faceAim = origFaceAim
  }
})

test('W17B-D5: bridgeToIsland creeps past block edge (>0.58 overhang) so side face becomes visible (w17a-l2-dragon-e2e s2)', async () => {
  const buildMod = require('../src/build')
  const { bridgeToIsland } = require('../src/dragon/bridge-to-island')
  const origPlaceBlockAt = buildMod.placeBlockAt
  try {
    let placeTries = 0
    const blocks = new Map<string, string>()
    // 1 obsidian platform block at (100, 48, 0), void at (99, 48, 0), solid end_stone island at (98, 48, 0) + (97, 48, 0)
    blocks.set('100,48,0', 'obsidian')
    for (let x = 96; x <= 98; x++) {
      for (let z = -2; z <= 2; z++) blocks.set(`${x},48,${z}`, 'end_stone')
    }
    const pos = new Vec3(100.5, 49, 0.5)
    const controls: Record<string, boolean> = {}
    let sawOverhang = false
    const timer = setInterval(() => {
      // Simulate sneak movement toward -X at ~1.3 bl/s (0.065 bl per 50ms) clamped to block overhang 99.72
      if (controls.forward && controls.sneak) {
        const nextX = pos.x - 0.065
        const minX = blocks.has('99,48,0') ? 96.5 : 99.72
        pos.x = Math.max(minX, nextX)
      } else if (controls.forward && !controls.sneak) {
        pos.x -= 0.15
      }
    }, 30)
    try {
      buildMod.placeBlockAt = async (bot: any, target: Vec3) => {
        placeTries++
        // Side face of (100,48,0) toward -X is only visible once bot center overhangs x < 99.92 (proj > 0.58)!
        if (target.x === 99 && bot.entity.position.x > 99.92) {
          return { ok: false, reason: 'грань постановки не видна' }
        }
        if (target.x === 99) sawOverhang = true
        blocks.set(`${target.x},${target.y},${target.z}`, 'cobblestone')
        return { ok: true }
      }
      const bot: any = {
        entity: { position: pos, onGround: true, yaw: Math.PI / 2, pitch: 0 },
        health: 20,
        food: 20,
        entities: {},
        inventory: { items: () => [{ name: 'cobblestone', count: 64 }] },
        blockAt: (p: Vec3) => {
          const k = `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`
          const name = blocks.get(k) || 'air'
          return { name, boundingBox: name === 'air' ? 'empty' : 'block', position: p.floored() }
        },
        look: async (yaw: number, pitch: number) => { bot.entity.yaw = yaw; bot.entity.pitch = pitch },
        lookAt: async () => {},
        setControlState: (k: string, v: boolean) => { controls[k] = v },
        getControlState: (k: string) => !!controls[k],
        clearControlStates: () => { for (const k of Object.keys(controls)) controls[k] = false },
        once: (_ev: string, fn: () => void) => setImmediate(fn)
      }
      const rep: any = {}
      const out = await bridgeToIsland({ bot }, { aborted: false, noRise: true, stats: { dodges: {} } }, rep)
      assert.equal(sawOverhang, true, 'creepToEdge must overhang past x=99.92 so side face becomes visible')
      assert.ok(placeTries >= 2, `expected retry after creepToEdge overhang, got ${placeTries}`)
      assert.ok(out.placed >= 1, `expected at least 1 bridge block placed, got ${JSON.stringify(out)}`)
      assert.equal(out.stopped, undefined, `bridge must reach island without stopping: ${JSON.stringify(out)}`)
    } finally {
      clearInterval(timer)
    }
  } finally {
    buildMod.placeBlockAt = origPlaceBlockAt
  }
})

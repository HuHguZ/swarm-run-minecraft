'use strict'
// Wave 22 Endgame: stronghold mode=room silverfish protection (no Tactical flee abort at hp>=10) +
// roomEyes/roomWalk silverfish sweep & spawner break, underground desert non-ocean guard (w21 s2),
// and dragon melee 'голова дракона' skipMelee/fightSurvive HURT_PAD fix (w20 dragon-e2e s1: 301x evade).
import test = require('node:test')
import assert = require('node:assert/strict')
import { EventEmitter } from 'node:events'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { Vec3 } from 'vec3'
import { TacticalSystem } from '../src/tactics/minecraft/system'
import { type TacticalState } from '../src/tactics/state'
import { PHASE } from '../src/dragon/dig-down-to'
import { fightSurvive } from '../src/dragon/pillar-run/fight-steps'
import { goReport } from '../src/endportal/go-steps'

function makeTacticalState (over: Partial<TacticalState> = {}): TacticalState {
  return {
    dimension: 'minecraft:overworld',
    at: 1000,
    health: 20,
    food: 20,
    armor: 2,
    weapon: true,
    shield: true,
    enemies: [
      { id: 50, kind: 'silverfish', distance: 2.0, player: false, threatening: true, hit: 1 },
      { id: 51, kind: 'silverfish', distance: 2.4, player: false, threatening: true, hit: 1 }
    ],
    incomingProjectiles: [],
    burning: false, hotFloor: false, wither: false, poison: false, hungry: false,
    lava: false, lavaAhead: false, fireResistance: false, explosion: false,
    dangerousFall: false, emergencyController: false, waterEmergency: false,
    inWater: false, drowning: false, criticalAir: false, waterEscape: false,
    inWeb: false, inCloud: false, endermanExposed: false, piglinWitnesses: false,
    cover: false, portal: false, escapeRoute: false, blocks: 64, water: true,
    edible: true, canFight: true, contact: true, niche: false, netherHide: false,
    ghastEdge: false, shelter: null, protectedEncounter: false, embedded: false,
    airborne: false, aerialCombat: false, flightEscape: false, pearlEscape: false,
    fireResistancePotion: false, lavaClimb: false, lavaEscapePending: false,
    webBoatEscape: false, boatLavaHop: false,
    ...over
  } as TacticalState
}

test('W22-1: TacticalSystem keeps stronghold mode=room owned against silverfish cluster at hp>=10 and still yields on lava or hp<10', () => {
  let aborted = false
  const ctl: any = { get aborted () { return aborted }, abort () { aborted = true }, onAbort: [], interruptedBy: null }
  const bot: any = Object.assign(new EventEmitter(), {
    entity: { id: 1, position: new Vec3(-1212, -3, -1108), onGround: true, yaw: 0, pitch: 0 },
    game: { dimension: 'minecraft:overworld' },
    health: 20, food: 20,
    entities: {
      50: { id: 50, name: 'silverfish', isValid: true, position: new Vec3(-1211, -3, -1108) },
      51: { id: 51, name: 'silverfish', isValid: true, position: new Vec3(-1210, -3, -1108) }
    },
    inventory: { items: () => [], slots: [] },
    blockAt: () => ({ name: 'stone_bricks', boundingBox: 'block' }),
    clearControlStates () {}, setControlState () {},
    _client: new EventEmitter()
  })
  const session: any = {
    bot, bus: new EventEmitter(),
    current: { name: 'stronghold', params: { mode: 'room' }, ctl },
    cfg: { lowHealth: 8 }, replanRevision: 0
  }
  let st = makeTacticalState({ health: 20 })
  let executed = 0
  const sys = new TacticalSystem(session, {
    observe: () => st,
    execute: async () => { executed++; return { ok: true } },
    record: () => {}
  })
  sys.attach(bot)
  try {
    // 1) Silverfish cluster during mode=room at hp=20 -> stronghold owns it, 0 aborts/preempts!
    sys.update(true)
    assert.equal(ctl.aborted, false, 'silverfish cluster at hp=20 must NOT abort stronghold mode=room')
    assert.equal(executed, 0)

    // 2) Still owned down to hp=10 (no deadly campaign flee in dead-end portal staircase)
    st = makeTacticalState({ health: 10 })
    sys.update(true)
    assert.equal(ctl.aborted, false, 'silverfish at hp=10 must NOT abort stronghold mode=room')
    assert.equal(executed, 0)

    // 3) Lava hazard MUST still abort immediately!
    st = makeTacticalState({ health: 20, lava: true })
    sys.update(true)
    assert.equal(ctl.aborted, true, 'lava during stronghold mode=room must still abort')
  } finally {
    sys.detach()
  }
})

test('W22-2: room-steps.ts fights close silverfish in roomWalk/roomEyes and calls breakRoomSpawner when frames spotted', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../src/endportal/room-steps.ts'), 'utf8')
  assert.match(src, /function silverfishNear/, 'room-steps.ts must define silverfishNear')
  assert.match(src, /breakRoomSpawner\(session, ctl, rx\.seenFrames\[0\]\.position, deadline\)/, 'roomEyes must break spawner on spotting portal frames')
  assert.match(src, /target: 'silverfish'/, 'roomWalk/roomEyes must proactively kill nearby silverfish')
})

test('W22-3: goReport never classifies underground y=47 tunnel as ocean while surface y=62 still emits ocean.alternatives', () => {
  const mkBot = (y: number, sky: boolean) => ({
    entity: { position: new Vec3(971, y, 1156) },
    inventory: { items: () => [] },
    blockAt: (v: Vec3) => ({
      name: !sky && v.y > y + 1 ? 'stone' : 'air',
      boundingBox: !sky && v.y > y + 1 ? 'block' : 'empty',
      skyLight: sky ? 15 : 0
    })
  })
  const baseGx = {
    session: {},
    t0: Date.now(),
    tDescent: Date.now(),
    corner: { x: 976, z: 1152 },
    walks: [],
    throws: [],
    refined: true,
    shaft: { x: 980, z: 1156 },
    dig: { found: null, dug: 0, stopped: 'над лестницей старта нет суши, обойти не вышло: сухой земли (без воды в 2 блоках) в 112 блоках нет' },
    around: { ok: false, why: 'сухой земли (без воды в 2 блоках) в 112 блоках нет' },
    broke: null
  }
  const repUnder = goReport({ ...baseGx, bot: mkBot(47, false) } as any)
  assert.equal(repUnder.ocean, undefined, 'underground y=47 without sky must NEVER emit ocean')

  const repSurf = goReport({ ...baseGx, bot: mkBot(62, true) } as any)
  assert.ok(repSurf.ocean && repSurf.ocean.ocean === true && Array.isArray(repSurf.ocean.alternatives),
    'surface ocean at y=62 must still emit ocean.alternatives')

  const wetSrc = fs.readFileSync(path.resolve(__dirname, '../src/endportal/wet.ts'), 'utf8')
  assert.match(wetSrc, /surfaceY\(bot, x, z, Math\.max\(me\.y, 110\)\)/, 'goAround must scan surfaceY from >=110')
  const goSrc = fs.readFileSync(path.resolve(__dirname, '../src/endportal/go-steps.ts'), 'utf8')
  assert.match(goSrc, /\(!skyAbove\(bot\) && me3\.y < 56\)/, 'dry underground y<56 must count as underground')
  assert.match(goSrc, /мост не встал\|за ступенью обрыв/, 'cave overhang shaft shift must trigger even when dug > 3')
})

test('W22-4: walk.ts skipMelee matches "голова дракона" and fightSurvive ignores HURT_PAD=1.5 outside real 1.05 box while evading inside 1.05', async () => {
  const walkSrc = fs.readFileSync(path.resolve(__dirname, '../src/dragon/pillar-run/walk.ts'), 'utf8')
  const matches = walkSrc.match(/bad\.kind === 'голова дракона'/g) || []
  assert.equal(matches.length, 2, `expected both walkTo and walkOnce skipMelee to match 'голова дракона', got ${matches.length}`)

  // Build head box at [0..1, 62..63, 0..1]; player AABB has width 0.6 (+/-0.3).
  // At x=2.65: player min.x=2.35 -> dist from head max.x=1.0 is 1.35:
  //   - INSIDE HURT_PAD=1.5 (1.0 + 1.5 = 2.5 > 2.35) -> dangerAt returns 'голова дракона'
  //   - OUTSIDE real 1.05 hurt box (1.0 + 1.05 = 2.05 < 2.35) -> swordPerchHeadPad MUST suppress evade!
  const parts = {
    head: { min: new Vec3(0, 62, 0), max: new Vec3(1, 63, 1) },
    neck: { min: new Vec3(-2, 62, 0), max: new Vec3(-1, 63, 1) },
    headC: new Vec3(0.5, 62.5, 0.5),
    dir: new Vec3(1, 0, 0)
  }
  const mkBot = (x: number): any => ({
    entity: { position: new Vec3(x, 62, 0.5), onGround: true, yaw: 0, pitch: 0 },
    health: 20,
    food: 20,
    entities: {},
    inventory: { items: () => [{ name: 'iron_sword', count: 1 }], slots: new Array(45).fill(null) },
    blockAt: (v: Vec3) => ({ name: Math.floor(v.y) <= 61 ? 'end_stone' : 'air', position: v.floored(), boundingBox: Math.floor(v.y) <= 61 ? 'block' : 'empty' }),
    setControlState: () => {},
    clearControlStates: () => {}
  })
  const fxSafe: any = {
    session: { bot: mkBot(2.65) },
    bot: mkBot(2.65),
    ctl: { aborted: false, bedsOnly: false, beds: false },
    rep: {},
    stats: { dodges: {} },
    st: null
  }
  const turnSafe = await fightSurvive(fxSafe, {
    ph: PHASE.SCANNING,
    ctx: { clouds: [], fireballs: [], parts, breath: null }
  } as any)
  assert.equal(turnSafe, undefined, 'fightSurvive must NOT evade HURT_PAD=1.5 when outside real 1.05 box on sword perch')
  assert.equal(fxSafe.stats.dodges['от головы'], undefined)

  // At x=2.20: player min.x=1.90 -> dist from head max.x=1.0 is 0.90 < 1.05 -> MUST evade!
  const botDanger = mkBot(2.20)
  botDanger.entities = { 1: { id: 1, name: 'ender_dragon', position: new Vec3(-4, 62, 0.5), yaw: 0, metadata: [] } }
  const fxDanger: any = {
    session: { bot: botDanger },
    bot: botDanger,
    ctl: { aborted: true, bedsOnly: false, beds: false },
    rep: {},
    stats: { dodges: {} },
    st: null
  }
  const turnDanger = await fightSurvive(fxDanger, {
    ph: PHASE.SCANNING,
    ctx: { clouds: [], fireballs: [], parts, breath: null }
  } as any)
  assert.equal(turnDanger, 'next', 'fightSurvive MUST still evade when inside real 1.05 head hurt box')
  assert.equal(fxDanger.stats.dodges['от головы'], 1)
})

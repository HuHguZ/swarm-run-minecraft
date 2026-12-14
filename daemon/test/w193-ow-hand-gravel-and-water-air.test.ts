'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { Vec3 } from 'vec3'
import { digUp } from '../src/build'
import { campaignVm } from './campaign-source'

// ============================================================================
// W193-1 (P0 #1 — w192-l3/slot-2@69.6m suffocated in a wall at (26,72,14) with
//   0 pickaxes during tunnel(up, hand:true)):
//   A) Real build.digUp(hand:true) checks for gravel/sand/red_sand on or above
//      the ceiling plug BEFORE calling bot.dig() -> refuses with 0 digs instead
//      of dumping a falling gravel column onto a bare-handed bot!
//      (Control: solid stone with no falling blocks above still digs normally.)
//   B) rest() in guards.ts calls markFallingCeiling() and skips surface(pillar)
//      when tunnel(up) stops on "сверху сыплется блок", so the next rest climb
//      sidesteps >=3 bl. out of the gravel column.
// ============================================================================

test('W193-1: bare-hand digUp refuses gravel/sand ceiling column before digging, and rest() marks falling ceiling', async () => {
  // Subcase A1: stone plug at y+2 holding gravel column at y+3 -> 0 digs!
  const makeDigBot = (layers: Record<number, string>) => {
    let digCalls = 0
    const bot: any = {
      entity: { position: new Vec3(26.5, 72, 14.5), onGround: true },
      health: 8,
      game: { dimension: 'overworld' },
      inventory: { items: () => [], slots: [] },
      heldItem: null,
      equip: async () => {},
      blockAt: (p: any) => {
        const y = Math.floor(p.y)
        const name = layers[y] || 'air'
        return {
          name,
          position: new Vec3(Math.floor(p.x), y, Math.floor(p.z)),
          boundingBox: name === 'air' ? 'empty' : 'block',
          hardness: name === 'stone' ? 1.5 : name === 'gravel' ? 0.6 : 0
        }
      },
      dig: async () => { digCalls++ }
    }
    return { bot, getDigs: () => digCalls }
  }

  const plugUnderGravel = makeDigBot({ 74: 'stone', 75: 'gravel', 76: 'gravel' })
  const rPlug = await digUp(plugUnderGravel.bot, { aborted: false }, { blocks: 1, tower: false, hand: true })
  assert.equal(plugUnderGravel.getDigs(), 0, 'hand:true digUp must NOT dig stone plug supporting gravel at y+3')
  assert.equal(rPlug.dug, 0)
  assert.match(String(rPlug.stopped || ''), /сверху сыплется блок/)

  const gravelAt2 = makeDigBot({ 74: 'gravel', 75: 'gravel' })
  const rGravel = await digUp(gravelAt2.bot, { aborted: false }, { blocks: 1, tower: false, hand: true })
  assert.equal(gravelAt2.getDigs(), 0, 'hand:true digUp must NOT dig gravel directly overhead')
  assert.match(String(rGravel.stopped || ''), /сверху сыплется блок/)

  // Control: solid stone with air above still digs cleanly with hand:true
  const cleanStone = makeDigBot({ 74: 'stone', 75: 'air', 76: 'air' })
  const rClean = await digUp(cleanStone.bot, { aborted: false }, { blocks: 1, tower: false, hand: true })
  assert.equal(cleanStone.getDigs(), 1, 'hand:true digUp must still dig clean stone without falling blocks above')
  assert.equal(rClean.dug, 1)

  // Subcase B: rest() calls markFallingCeiling() and skips surface(pillar) after tunnel(up) falling-block stop
  const acts: Array<{ m: string; p: any }> = []
  let markedFalling = 0
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld', health: 8, food: 13,
      pos: { x: 26, y: 72, z: 14 },
      inventory: { cobblestone: 165, dirt: 45, stone_sword: 1 },
      tactics: { threatLevel: 0 }
    };
    sit = { surface: false, night: false, inWater: false, inLava: false, onFire: false, buried: false, foes: 0 };
    died = false;
    resting = false;
    fighting = false;
    restEscapeClimb = false;
    log = () => {};
    sense = async () => {};
    nearFallingCeiling = () => false;
    markFallingCeiling = () => { onMark(); };
    setRestIdleUntil = () => {};
    act = async (m, p = {}) => {
      onAct(m, p);
      if (m === 'tunnel' && p.direction === 'up') {
        return { status: 'done', detail: { stopped: 'сверху сыплется блок — столб здесь не веду' } };
      }
      return { status: 'done', detail: { walked: 1 } };
    };
    module.exports = { rest };
  `, {
    globals: {
      onAct: (m: string, p: any) => acts.push({ m, p }),
      onMark: () => { markedFalling++ }
    }
  })

  await ctx.module.exports.rest(16)
  assert.equal(markedFalling, 1, 'rest() must call markFallingCeiling() when tunnel(up) reports falling ceiling')
  assert.equal(acts.some(a => a.m === 'surface'), false,
    `rest() must NOT call surface(preferPillar:true) right after tunnel(up) hit falling gravel; acts=${JSON.stringify(acts)}`)
})

// ============================================================================
// W193-2 (P0 #2 — w192-l3/slot-3@50.3m drowned at (192,55,-284) with hp=20,
//   stone_pickaxe×4, roof=true, floor=false):
//   A) Floating without floor (floor:false) or near sea level (y=55 >= 54)
//      skips 25x-penalized underwater tunnel(up, 3) and immediately calls
//      TACTICAL-immune unstuck{} (falling back to refuge(shore) on TACTICAL).
//   B) At deep y=45 with solid floor, if tunnel(up, 3) is interrupted by
//      TACTICAL, leaveWater() immediately runs unstuck{} -> refuge(shore)!
// ============================================================================

test('W193-2: leaveWater skips underwater tunnel(up) when floating (floor:false) or y>=54, and falls back to unstuck/refuge if deep tunnel(up) aborts', async () => {
  // Subcase A: exact w192-l3/slot-3 at y=55, roof=true, floor=false, stone_pickaxe×4
  const callsFloat: Array<{ m: string; p: any }> = []
  const ctxFloat = campaignVm(`
    resetUndergroundWaterState();
    state = {
      dimension: 'overworld', health: 20, food: 20, oxygen: 6,
      pos: { x: 191, y: 55, z: -284 },
      inventory: { stone_pickaxe: 4, iron_pickaxe: 1, cobblestone: 151 },
      tactics: { threatLevel: 3 }
    };
    sit = {
      surface: false, night: true, inWater: true, inLava: false, onFire: false, foes: 0,
      work: { walls: 0, roof: true, floor: false, sealed: false }
    };
    died = false;
    fighting = false;
    log = () => {};
    sense = async () => {};
    act = async (m, p = {}) => {
      onAct(m, p);
      if (m === 'unstuck') { sit.inWater = false; state.pos.y = 62; return { status: 'done', detail: {} }; }
      return { status: 'done', detail: {} };
    };
    module.exports = { leaveWater };
  `, { globals: { onAct: (m: string, p: any) => callsFloat.push({ m, p }) } })

  const okFloat = await ctxFloat.module.exports.leaveWater()
  assert.equal(okFloat, true)
  assert.equal(callsFloat[0]?.m, 'unstuck', `floating at y=55 (floor:false) must run unstuck first, not 25x-slow tunnel(up); calls=${JSON.stringify(callsFloat)}`)
  assert.equal(callsFloat.some(c => c.m === 'tunnel'), false, 'must NOT call tunnel(up) while floating without floor at y=55')

  // Subcase B: deep y=45 with solid floor where tunnel(up, 3) is interrupted by TACTICAL -> immediate unstuck -> refuge(shore)
  const callsDeep: Array<{ m: string; p: any }> = []
  const ctxDeep = campaignVm(`
    resetUndergroundWaterState();
    state = {
      dimension: 'overworld', health: 16, food: 20, oxygen: 6,
      pos: { x: 100, y: 45, z: -100 },
      inventory: { stone_pickaxe: 3, cobblestone: 64 },
      tactics: { threatLevel: 3 }
    };
    sit = {
      surface: false, night: false, inWater: true, inLava: false, onFire: false, foes: 0,
      work: { walls: 3, roof: true, floor: true, sealed: false }
    };
    died = false;
    fighting = false;
    log = () => {};
    sense = async () => {};
    act = async (m, p = {}) => {
      onAct(m, p);
      if (m === 'tunnel') return { status: 'interrupted', code: 'TACTICAL', detail: {} };
      if (m === 'unstuck') return { status: 'interrupted', code: 'TACTICAL', detail: {} };
      if (m === 'refuge' && p.shore) { sit.inWater = false; return { status: 'done', detail: { how: 'shore', code: 'OK' } }; }
      return { status: 'done', detail: {} };
    };
    module.exports = { leaveWater };
  `, { globals: { onAct: (m: string, p: any) => callsDeep.push({ m, p }) } })

  const okDeep = await ctxDeep.module.exports.leaveWater()
  assert.equal(okDeep, true)
  assert.deepEqual(callsDeep.map(c => c.m), ['tunnel', 'unstuck', 'refuge'],
    `deep tunnel(up) TACTICAL abort must immediately fall back to unstuck -> refuge(shore); calls=${JSON.stringify(callsDeep)}`)
})

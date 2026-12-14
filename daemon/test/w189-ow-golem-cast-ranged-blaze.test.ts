'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { Vec3 } from 'vec3'
import { campaignVm } from './campaign-source'
import { golemKill } from '../src/fauna/golem'

// ============================================================================
// W189-1 (P0 #1 — w188-l3 s1@6.6m Iron Golem):
//   A) When perched safely above an angry golem (y=70 vs golem y=67) next to a
//      wall/step (so sideAir stops at h<2), golemKill({ angry: true }) keeps the
//      perch and NEVER walks off the pillar via pathfinder toward the angry golem!
//   B) When on the ground next to an angry golem, golemKill({ angry: true })
//      immediately aborts ("злой голем на земле — не подхожу") with 0 approach!
// ============================================================================

test('W189-1: golemKill with angry:true keeps wall-adjacent perch and refuses ground approach toward angry golem', async () => {
  const makeSession = (botY: number, golemY: number) => {
    const goalsSet: any[] = []
    const golem: any = { id: 77, name: 'iron_golem', position: new Vec3(33, golemY, 44), width: 1.4, height: 2.7, isValid: true }
    const bot: any = {
      health: 20,
      entity: { position: new Vec3(30.5, botY, 43.5), width: 0.6, height: 1.8, yaw: 0, pitch: 0 },
      entities: { 77: golem },
      heldItem: null,
      inventory: { items: () => [{ name: 'cobblestone', count: 16 }] },
      blockAt: (p: Vec3) => {
        const y = Math.floor(p.y)
        // Ground at y <= 66, pillar at (30, 67..69, 43) AND an adjacent wall block at (31, 68, 43)
        // that breaks sideAir at h=1!
        if (y <= 66) return { position: p.floored(), name: 'grass_block', boundingBox: 'block' }
        if (Math.floor(p.x) === 30 && Math.floor(p.z) === 43 && y < botY) return { position: p.floored(), name: 'cobblestone', boundingBox: 'block' }
        if (Math.floor(p.x) === 31 && Math.floor(p.z) === 43 && y === 68) return { position: p.floored(), name: 'oak_planks', boundingBox: 'block' }
        return { position: p.floored(), name: 'air', boundingBox: 'empty' }
      },
      world: { raycast: () => null },
      canSeeBlock: () => true,
      on: () => {},
      removeListener: () => {},
      lookAt: async () => {},
      equip: async () => {},
      attack: () => {},
      pathfinder: {
        setGoal: (g: any) => { if (g) goalsSet.push(g) }
      }
    }
    return { session: { bot, _golemAngry: new WeakSet([golem]) }, goalsSet }
  }

  // Subcase A: perched at y=70 next to a wall block above angry golem at y=67 -> keeps perch, 0 pathfinder goals off pillar!
  {
    const { session, goalsSet } = makeSession(70, 67)
    const ctl: any = { aborted: false, onAbort: [] }
    // Abort quickly once perch is verified so test doesn't wait 30s
    const origAttack = session.bot.attack
    void origAttack
    setTimeout(() => { ctl.aborted = true }, 120)
    const res = await golemKill(session, ctl, { radius: 64, timeoutSeconds: 20, angry: true })
    assert.equal(goalsSet.length, 0, `must NEVER walk off perch toward angry golem; goals=${JSON.stringify(goalsSet)}`)
    assert.ok(res.steps.some((s: string) => /уже на возвышении|уже на столбе/.test(s)), `expected perch recognition; steps=${JSON.stringify(res.steps)}`)
  }

  // Subcase B: on ground (y=67) next to angry golem (y=67) -> immediately refuses approach!
  {
    const { session, goalsSet } = makeSession(67, 67)
    const ctl: any = { aborted: false, onAbort: [] }
    const res = await golemKill(session, ctl, { radius: 64, timeoutSeconds: 20, angry: true })
    assert.equal(goalsSet.length, 0, `must NEVER pathfind on ground toward angry golem; goals=${JSON.stringify(goalsSet)}`)
    assert.ok(res.steps.some((s: string) => /злой голем на земле — не подхожу/.test(s)), `expected ground abort; steps=${JSON.stringify(res.steps)}`)
  }
})

// ============================================================================
// W189-2 (P0 #2 — w188-l3 s2@31.9m lava death on 2nd portal(cast) right after
//   TACTICAL "лава не застыла"):
//   stageCast MUST stop immediately on a TACTICAL-interrupted castForKit(),
//   sense() + escape_fire if inLava/onFire, and NEVER invoke castForKit() a 2nd time!
// ============================================================================

test('W189-2: stageCast stops on TACTICAL castForKit interrupt and runs escape_fire instead of retrying portal(cast) in lava', async () => {
  let castCalls = 0
  const acts: Array<{ m: string; p: any }> = []
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld', health: 20, food: 20,
      pos: { x: 54, y: -53, z: -106 },
      inventory: { water_bucket: 1, flint_and_steel: 1, iron_pickaxe: 1, cobblestone: 120 }
    };
    sit = { surface: false, night: true, inWater: false, inLava: false, onFire: false, foes: 0 };
    known.portal = null;
    known.lava = { x: 52, y: -55, z: -106 };
    setLavaSourceKnown(true);
    died = false;
    strategyInterrupted = false;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    readMemory = async () => {};
    recoverGuard = async () => {};
    unclutter = async () => {};
    skyLavaLook = async () => false;
    lootSeenStructures = async () => {};
    castForKit = async () => {
      onCast();
      sit.inLava = true;
      return { status: 'interrupted', code: 'TACTICAL', detail: { stopped: 'клетка 55,-53,-104: лава не застыла' } };
    };
    act = async (m, p = {}) => {
      onAct(m, p);
      if (m === 'escape_fire') { sit.inLava = false; sit.onFire = false; }
      return { status: 'done', detail: {} };
    };
    module.exports = { runCast: () => stageRun('cast')() };
  `, {
    globals: {
      onCast: () => { castCalls++ },
      onAct: (m: string, p: any) => acts.push({ m, p })
    }
  })

  await ctx.module.exports.runCast()
  assert.equal(castCalls, 1, `must NEVER invoke castForKit a 2nd time after TACTICAL interrupt; castCalls=${castCalls}`)
  assert.ok(acts.some(a => a.m === 'escape_fire'), `must run escape_fire when inLava after TACTICAL cast; acts=${JSON.stringify(acts)}`)
})

// ============================================================================
// W189-3 (P0 #3 — w188-l3 s4@81.8m Skeleton at y=-14, 0 pickaxes, 710 blocks):
//   A) answerThreat() shielded ranged fight that takes >=4 dmg with 0 swings &
//      0 kills underground with >=6 blocks seals a fast box immediately!
//   B) rest() at hp=9, foes=3, 0 pickaxes, >=6 blocks underground seals a fast
//      shelter(box) instead of running open-cave refuge 'бегство' hp 10->0!
// ============================================================================

test('W189-3: 0-swing damaged shield fight and hp<=10 0-pickaxe underground crowd rest both seal fast shelter(box)', async () => {
  // Subcase A: answerThreat shielded fight -> 0 swings, hp 20->9 -> fast shelter(box)!
  {
    const acts: Array<{ m: string; p: any }> = []
    const ctx = campaignVm(`
      resetSealedBurrow();
      state = {
        dimension: 'overworld', health: 20, food: 18,
        pos: { x: 304, y: -14, z: -226 },
        offHand: [{ name: 'shield' }],
        inventory: { stone_sword: 1, netherrack: 710 }
      };
      sit = {
        surface: false, night: false, inWater: false, inLava: false, buried: false,
        armed: true, verdict: 'бить', foes: 3,
        first: { name: 'skeleton', dist: 6, ranged: true },
        fight: { first: { name: 'skeleton', dist: 6, ranged: true }, order: [{ name: 'skeleton', dist: 6, ranged: true }] }
      };
      died = false;
      fighting = false;
      log = () => {};
      sense = async () => {};
      nearWalkers = async () => 1;
      act = async (m, p = {}) => {
        onAct(m, p);
        if (m === 'fight') {
          state.health = 9;
          return { status: 'done', detail: { target: 'skeleton', swings: 0, landed: 0 } };
        }
        if (m === 'shelter' && p.mode === 'box') return { status: 'done', detail: { sealed: true } };
        return { status: 'done', detail: {} };
      };
      module.exports = { answerThreat, inSealedBurrow };
    `, { globals: { onAct: (m: string, p: any) => acts.push({ m, p }) } })

    await ctx.module.exports.answerThreat('arrow', 'skeleton')
    const fightCall = acts.find(a => a.m === 'fight')
    assert.ok(fightCall && fightCall.p.retreatAtHealth >= 12, `expected retreatAtHealth>=12 under underground crowd, got ${fightCall?.p?.retreatAtHealth}`)
    assert.ok(acts.some(a => a.m === 'shelter' && a.p?.mode === 'box'), `expected fast shelter(box) after 0-swing 20->9 fight; acts=${JSON.stringify(acts)}`)
    assert.equal(ctx.module.exports.inSealedBurrow(), true)
  }

  // Subcase B: rest() at hp=9, foes=3, 0 pickaxes, 710 blocks -> fast shelter(box) instead of open refuge!
  {
    const acts: Array<{ m: string; p: any }> = []
    const ctx = campaignVm(`
      resetSealedBurrow();
      state = {
        dimension: 'overworld', health: 9, food: 18,
        pos: { x: 304, y: -14, z: -226 },
        offHand: [{ name: 'shield' }],
        inventory: { stone_sword: 1, netherrack: 710, melon_slice: 12 }
      };
      sit = {
        surface: false, night: false, inWater: false, inLava: false, buried: false,
        foes: 3, work: { sealed: false },
        first: { name: 'skeleton', dist: 6, ranged: true },
        fight: { first: { name: 'skeleton', dist: 6, ranged: true }, order: [{ name: 'skeleton', dist: 6, ranged: true }] }
      };
      died = false;
      resting = false;
      fighting = false;
      log = () => {};
      sense = async () => {};
      act = async (m, p = {}) => {
        onAct(m, p);
        if (m === 'shelter' && p.mode === 'box') { sit.work.sealed = true; state.health = 16; return { status: 'done', detail: { sealed: true } }; }
        return { status: 'done', detail: {} };
      };
      module.exports = { rest };
    `, { globals: { onAct: (m: string, p: any) => acts.push({ m, p }) } })

    await ctx.module.exports.rest(16)
    assert.ok(acts.some(a => a.m === 'shelter' && a.p?.mode === 'box'), `expected fast shelter(box) at hp=9 foes=3 0-pick; acts=${JSON.stringify(acts)}`)
    assert.equal(acts.some(a => a.m === 'refuge'), false, `must NOT call open refuge before trying box; acts=${JSON.stringify(acts)}`)
  }
})

// ============================================================================
// W189-4 (P0 #4 — w188-l25 s3@4.2m Blaze hp 9->0 on naked flee(8) in guards.ts):
//   In Nether at hp=9, foes=1 (Blaze), burning on dry ground (!inLava) with
//   pickaxe + 164 blocks + cooked_mutton, rest() runs escape_fire FIRST and
//   then burrows via ne_burrow (NOT naked flee(8) in Blaze LOS)!
// ============================================================================

test('W189-4: rest() in Nether burning on dry ground at hp=9 under Blaze runs escape_fire then ne_burrow instead of naked flee(8)', async () => {
  const acts: Array<{ m: string; p: any }> = []
  const ctx = campaignVm(`
    state = {
      dimension: 'the_nether', health: 9, food: 18, onFire: true, fireResistance: false,
      pos: { x: 66, y: 62, z: 19 },
      inventory: { iron_pickaxe: 1, stone_pickaxe: 2, netherrack: 164, cooked_mutton: 8 }
    };
    sit = {
      surface: false, night: false, inWater: false, inLava: false, onFire: true, buried: false,
      foes: 1,
      first: { name: 'blaze', dist: 12, ranged: true },
      fight: { first: { name: 'blaze', dist: 12, ranged: true }, order: [{ name: 'blaze', dist: 12, ranged: true }] }
    };
    died = false;
    resting = false;
    fighting = false;
    log = () => {};
    sense = async () => {};
    act = async (m, p = {}) => {
      onAct(m, p);
      // On dry netherrack, body stays burning after escape_fire (no water in Nether)!
      if (m === 'ne_burrow') { state.health = 16; sit.foes = 0; return { status: 'done', detail: { ok: true, sealed: true } }; }
      return { status: 'done', detail: {} };
    };
    module.exports = { rest };
  `, { globals: { onAct: (m: string, p: any) => acts.push({ m, p }) } })

  await ctx.module.exports.rest(16)
  const names = acts.map(a => a.m)
  assert.equal(names[0], 'escape_fire', `escape_fire must still run FIRST; acts=${JSON.stringify(names)}`)
  assert.ok(names.includes('ne_burrow'), `must burrow via ne_burrow on dry ground with pickaxe+blocks instead of naked flee; acts=${JSON.stringify(names)}`)
  assert.equal(names.includes('flee'), false, `must NOT run naked flee(8) when ne_burrow succeeds; acts=${JSON.stringify(names)}`)
})

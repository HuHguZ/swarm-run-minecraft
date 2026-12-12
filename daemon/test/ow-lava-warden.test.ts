import test from 'node:test'
import assert from 'node:assert/strict'
import { campaignVm } from './campaign-source'

for (const mode of ['visible', 'hidden', 'blocked']) test(`W130/s6: west lava beneath a short probe, ${mode}`, async () => {
  const actions: string[] = []
  const c = campaignVm(`
    state = { health: 20, food: 12, dimension: 'overworld', pos: { x: -109, y: -54, z: 146 },
      inventory: { water_bucket: 1, fire_charge: 1, stone_pickaxe: 3, cobblestone: 64, stick: 4 } };
    sit = { surface: false, pickLeft: 290 };
    log = () => {};
    readMemory = refresh = spares = recoverGuard = unclutter = ensurePreNetherKit = async () => {};
    stopLava = async () => null;
    mobInTheWay = async () => false;
    castForKit = async p => { actions.push('cast:' + p.hint.x); known.portal = true; return { status: 'done' } };
    act = async (method, p) => {
      if (method === 'portal' && p.listen) {
        if (actions.includes('listen')) { actions.push('listen-again'); strategyInterrupted = true; return { detail: {} } }
        actions.push('listen');
        return { detail: { heard: [{ dir: 'west', below: true, flat: 2, dist: 2 }] } };
      }
      if (method === 'tunnel') {
        actions.push(p.direction + ':' + p.length);
        if (p.direction === 'up') state.pos.y++;
        if (p.length === 5 || (p.length === 4 && mode === 'blocked'))
          return { status: 'done', detail: { walked: 0, dug: 0, stopped: 'лава на -110,-55,146 (в 1 впереди снизу)' } };
        if (p.length === 4) {
          state.pos.x -= 4;
          return { status: 'done', detail: { walked: 4, dug: 8 } };
        }
        if (p.length === 24) return { status: 'interrupted' };
      }
      if (method === 'dig_down') state.pos.y -= p.depth;
      if (method === 'observe') {
        actions.push('observe');
        const blocks = mode === 'visible' ? [{ name: 'lava', nearest: { x: -112, y: -55, z: 145 } }] : [];
        return { status: 'done', detail: { blocks } };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { deepCast };
  `, { env: { ND_OW_HEAR: '1' }, globals: { actions, mode } })
  await c.module.exports.deepCast()
  assert.deepEqual(actions.slice(0, 4), ['listen', 'west:5', 'up:1', 'west:4'])
  const next = mode === 'blocked' ? ['north:24'] : ['observe', mode === 'visible' ? 'cast:-112' : 'listen-again']
  assert.deepEqual(actions.slice(4, 4 + next.length), next)
})

// W123/s10: a tunnel at -54 stopped just above lava, then a short peek
// stopped near a mob. Only the player's current sight or sound can identify it.
function fixture (signal: any) {
  const actions: any[] = []
  const c = campaignVm(`
    state = { health: 20, food: 19, dimension: 'overworld', pos: { x: 30, y: -54, z: -41 },
      inventory: { water_bucket: 1, fire_charge: 1, stone_pickaxe: 2, cobblestone: 64, stick: 4 } };
    sit = { surface: false, pickLeft: 250 };
    log = () => {};
    readMemory = refresh = spares = recoverGuard = unclutter = async () => {};
    stopLava = async () => null;
    mobInTheWay = async () => false;
    let peeked = false;
    act = async (method, p) => {
      actions.push({ method, ...p });
      if (method === 'tunnel' && p.length === 24) {
        state.pos = { x: 30, y: -54, z: -64 };
        return { status: 'done', detail: { walked: 23, stopped: 'лава на 30,-55,-65 (в 1 впереди снизу)' } };
      }
      if (method === 'tunnel' && p.direction === 'up') state.pos.y = -53;
      if (method === 'tunnel' && p.length === 4) {
        peeked = true;
        state.pos.z = -66;
        return { status: 'done', detail: { stopped: 'warden в 4.8 блоках впереди, достаёт сквозь породу' } };
      }
      if (method === 'perceive' && p.mode === 'entities' && peeked) return { status: 'done', detail: { entities: [signal] } };
      if (method === 'perceive' && p.mode === 'heard' && peeked) return { status: 'done', detail: { heard: [signal] } };
      if (method === 'goto') state.pos = { x: p.x, y: p.y, z: p.z };
      if (method === 'observe') known.portal = true;
      return { status: 'done', detail: {} };
    };
    module.exports = { deepCast };
  `, { env: { ND_OW_HEAR: '0' }, globals: { actions, signal } })
  return { run: c.module.exports.deepCast, actions }
}

for (const signal of [
  { name: 'warden', seen: true, dist: 5, pos: { x: 30, y: -52, z: -71 } },
  { name: 'warden', seen: false, heard: { who: 'warden', band: 'близко', dir4: 'north', ago: 1 } }
]) test(`W123/s10: retreat along the previous tunnel when a Warden is ${signal.seen ? 'visible' : 'audible'} at lava`, async () => {
  const f = fixture(signal)
  await f.run()
  const move = f.actions.find(a => a.method === 'goto')
  assert.ok(move?.walkOnly && move.descent === false)
  assert.equal(move.z, -41)
  assert.equal(f.actions.some(a => a.method === 'observe' || a.method === 'explore'), false)
})

test('a through-wall stop and a stale Warden sighting do not reveal a current threat', async () => {
  const f = fixture({ name: 'warden', seen: false, lastPos: { x: 30, y: -53, z: -68 }, ago: 30 })
  await f.run()
  assert.equal(f.actions.some(a => a.method === 'goto' || a.method === 'flee'), false)
  assert.equal(f.actions.some(a => a.method === 'observe'), true)
})

test('a subtitle without a tracked entity gives only a bearing, never a retreat back toward the sound', async () => {
  const f = fixture({ who: 'warden', dir4: 'south', band: 'близко', ago: 0.8 })
  await f.run()
  const move = f.actions.find(a => a.method === 'goto')
  assert.ok(move?.walkOnly && move.z < -66, 'the previous tunnel leads south toward the sound')
})

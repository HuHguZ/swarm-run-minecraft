import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import vm from 'node:vm'
import {createRequire} from 'node:module'
import {EventEmitter} from 'node:events'
import { cjsContext } from './cjs-context'
import { bodySource } from './source-fixture'
import { makeBlazeHarness } from './blaze-melee-fixture'
import { liveBlazes } from '../src/blaze/targets'
import { makeRadar } from '../src/blaze/radar'
const Vec3: typeof import('vec3').Vec3=require('vec3')
function fixture(){
  const file=path.resolve(__dirname,'../src/blaze.js'),native=createRequire(file),bot:any=new EventEmitter(),calls:string[]=[]
  const ctl={aborted:false},state={seen:false,fr:false}
  Object.assign(bot,{entity:{position:new Vec3(.5,65,.5)},pathfinder:{setGoal:()=>calls.push('stop')}})
  const context:any={module:{exports:{}},console,process,setTimeout,clearTimeout,fixtureState:state,
    require:id=>id==='./movement'?{...native(id),stuckGuard:()=>({promise:new Promise(()=>{}),stop(){}}),gotoPath:()=>{calls.push('path');const p:any=new Promise(()=>{});p.cancel=()=>calls.push('cancel');return p}}:
      id==='./game-clock'?{now:()=>0,setTimeout:()=>0,clearTimeout(){}}:native(id)}
  vm.runInNewContext(bodySource(file)+'\nhasEffect=()=>fixtureState.fr;watchers=()=>fixtureState.seen?1:0;',cjsContext(context))
  return{module:context.module.exports,bot,ctl,state,calls}
}
test('ne6 visible shooter selects fight or cover before the unguarded spawner approach, with no potion gate',()=>{
  const f=fixture()
  assert.equal(typeof f.module.canApproachSpawner,'function')
  assert.equal(f.module.canApproachSpawner(f.bot,new Set()),true)
  f.state.seen=true
  assert.equal(f.module.canApproachSpawner(f.bot,new Set()),false)
  f.state.fr=true
  assert.equal(f.module.canApproachSpawner(f.bot,new Set()),true)
  f.state.fr=false;f.state.seen=false
  assert.equal(f.module.canApproachSpawner(f.bot,new Set()),true,'cover removes the line of fire without requiring fire resistance')
})
test('a new line of fire cancels the running approach on the next physics observation, not after its time budget',async()=>{
  const f=fixture()
  assert.equal(typeof f.module.canApproachSpawner,'function')
  const work=f.module.walkNear(f.bot,f.ctl,new Vec3(16,70,0),7,60000,{stopIf:()=>!f.module.canApproachSpawner(f.bot,new Set())})
  await new Promise<void>(r=>setImmediate(r))
  f.state.seen=true;f.bot.emit('physicsTick')
  const result=await work
  assert.equal(result.ok,false)
  assert.ok(f.calls.includes('cancel'))
  assert.equal(f.bot.listenerCount('physicsTick'),0)
})

test('Подход из-под помоста отдаёт Nav один ход и прерывает его сразу при появлении цели', async () => {
  const prev = process.env.ND_USE_NAV
  process.env.ND_USE_NAV = '1'
  try {
    let walks = 0
    const foes = []
    const h = makeBlazeHarness({
      blazes: foes, pos: new Vec3(117.5, 54, 150.5), maxTicks: 1,
      nav: async (session, ctl, target, _limit, opts) => {
        walks++
        assert.equal(session.bot, h.bot)
        assert.equal(target.y, 63)
        assert.equal(opts.stopIf(), false)
        foes.push({ id: 2, name: 'blaze', position: new Vec3(119, 54, 150) })
        h.tick()
        assert.equal(opts.stopIf(), true)
        assert.equal(ctl.aborted, false, 'владельцем остаётся тот же бой')
        return { ok: false, stopped: 'stopIf' }
      }
    })
    await h.run()
    assert.equal(walks, 1)
  } finally {
    if (prev === undefined) delete process.env.ND_USE_NAV
    else process.env.ND_USE_NAV = prev
  }
})

test('Прицел и радар не сообщают координаты и момент зарядки за стеной', () => {
  const enemy = { id: 2, name: 'blaze', metadata: [0], position: new Vec3(4, 64, 0) }
  const bot: any = Object.assign(new EventEmitter(), {
    _client: new EventEmitter(), registry: { entitiesByName: { blaze: { metadataKeys: ['flags'] } } },
    entity: { position: new Vec3(.5, 64, .5) }, entities: { 2: enemy }
  })
  let wall = true
  bot.blockAt = (p: any) => wall && Math.floor(p.x) === 2
    ? { name: 'stone', boundingBox: 'block', position: p.floored(), shapes: [[0, 0, 0, 1, 1, 1]] }
    : { name: 'air', boundingBox: 'empty', position: p.floored(), shapes: [] }
  const radar = makeRadar(bot)
  try {
    bot.emit('entityUpdate', enemy)
    enemy.metadata[0] = 1
    bot.emit('entityUpdate', enemy)
    assert.deepEqual(liveBlazes(bot, new Set()), [])
    wall = false
    const visible = liveBlazes(bot, new Set())
    assert.deepEqual(visible, [enemy])
    assert.equal(radar.quietFor(enemy), 0)
    assert.equal(radar.shieldFrom(visible).x, enemy.position.x)
    const from = new Vec3(-2, 65, 0)
    assert.equal(radar.shieldFrom(visible, 0, [{ from, eta: 300 }]), from)
  } finally { radar.stop() }
})

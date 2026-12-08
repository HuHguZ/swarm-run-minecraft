import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import vm from 'node:vm'
import {createRequire} from 'node:module'
import {EventEmitter} from 'node:events'
import { cjsContext } from './cjs-context'
import { bodySource } from './source-fixture'

test('the real foxhole skill reports failed preparation separately from a completed empty hunt, without inventing a kill or pearl',async()=>{
  const file=path.resolve(__dirname,'../src/pearls.js'),native=createRequire(file),Vec3=native('vec3')
  const bot:any=new EventEmitter()
  Object.assign(bot,{entity:{position:new Vec3(.5,49,.5)},health:20,food:20,entities:{},inventory:{items:()=>[]},blockAt(){assert.fail('the no-site fixture supplies no visible geometry')}})
  const context:any={module:{exports:{}},console:{log(){}},process:{env:{ND_NE_RECOVER:'1'}},Set,Map,
    require:id=>id==='./game-clock'?{now:()=>0}:id==='./walkable'?{walkable:()=>[]}:id==='./build'?{...native(id),towerUp:async()=>({ok:false})}:
      id==='./items'?{...native(id),bestWeapon:()=>null}:native(id)}
  vm.runInNewContext(bodySource(file)+'\nfoxHere=()=>null;module.exports.testFoxhole=huntFoxhole;',cjsContext(context))
  const r=await context.module.exports.testFoxhole({bot,mcData:{}},{aborted:false,onAbort:[]},{count:12})
  assert.equal(r.prepared,false)
  assert.equal(r.kills,0)
  assert.equal(r.pearls.gained,0)
  assert.match(r.stopped,/ровного места/)
  assert.equal(bot.listenerCount('physicsTick'),0)
})

test('a cold foxhole site can move toward a visible enderman on another ledge without following one behind a wall', async () => {
  const file = path.resolve(__dirname, '../src/pearls.js')
  const native = createRequire(file)
  const Vec3 = native('vec3')
  const start = new Vec3(340.5, 82, 482.5)
  const bot = { entity: { position: start.clone() } }
  const mob = (id, x, y) => ({ id, position: new Vec3(x, y, start.z), height: 2.9 })
  const hidden = mob(1, 347, 80)
  const visible = mob(2, 359, 62)
  const goals = []
  const context = { module: { exports: {} as any }, console: { log () {} }, process, require: native,
    ray: (_bot, _eye, point) => point.x === visible.position.x,
    walk: async (_bot, _ctl, at) => {
      goals.push(at)
      if (goals.length === 1) { bot.entity.position = start.offset(2, -3, 0); return { ok: false } }
      bot.entity.position = at.clone()
      return { ok: true }
    } }
  vm.runInNewContext(bodySource(file) + '\nclearRay=ray;walkTo=walk;module.exports.approach=approachVisibleEnderman;', cjsContext(context))
  const fh = { bot, ctl: {}, endermen: () => [hidden, visible], hot: () => false, skipped: () => false, pending: () => [], inHole: () => false }
  assert.equal(await context.module.exports.approach(fh), true)
  assert.equal(goals.length, 2)
  assert.ok(goals.every(at => at.equals(visible.position.floored())))
  bot.entity.position = start.clone()
  assert.equal(await context.module.exports.approach({ ...fh, endermen: () => [hidden] }), false)
  assert.equal(goals.length, 2)
})

test('a foxhole fighter reselects the sword from its current slot after building a roof', async () => {
  const file = path.resolve(__dirname, '../src/pearls.js')
  const native = createRequire(file)
  const oldSword = { name: 'iron_sword', slot: 9 }
  const newSword = { name: 'iron_sword', slot: 37 }
  const fill = { name: 'netherrack', slot: 9 }
  const inventory = { slots: { 9: fill, 37: newSword } }
  const bot = { inventory, heldItem: fill, equip: async it => { bot.heldItem = inventory.slots[it.slot] } }
  const ctx = { module: { exports: {} as any }, process, console,
    require: id => id === './items' ? { ...native(id), bestWeapon: () => newSword } : native(id) }
  vm.runInNewContext(bodySource(file) + '\nmodule.exports.hold=holdHuntWeapon;', cjsContext(ctx))
  await ctx.module.exports.hold({ bot, weapon: oldSword })
  assert.equal(bot.heldItem, newSword)
})

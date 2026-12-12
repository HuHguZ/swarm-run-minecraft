import test from 'node:test'
import assert from 'node:assert/strict'
import { campaignVm } from './campaign-source'

test('EnterEnd replaces a worn pick before filling the portal and tolerates a missing recipe', async () => {
  for (const cobblestone of [3, 0]) {
    const calls: string[] = []
    const ctx = campaignVm(`
      state = { dimension: 'overworld', health: 20, food: 20,
        inventory: { crafting_table: 1, stick: 2, cobblestone: blocks, iron_pickaxe: 1 } };
      sit = { pickLeft: 7 };
      died = false;
      log = () => {};
      sense = refresh = async () => {};
      act = async (skill, args) => {
        if (skill === 'craft') { calls.push(args.item); state.inventory[args.item] = 1 }
        if (skill === 'stronghold') calls.push(args.mode);
        return { status: 'done' };
      };
      checkEndEntry = async () => { calls.push('check') };
      module.exports = { executeStrategy, ensureEndPickaxe };
    `, { globals: { calls, blocks: cobblestone },
      require: name => name.endsWith('/stages/end') ? ctx.module.exports : undefined })
    const result = await ctx.module.exports.executeStrategy({ skill: 'enterEnd' }, new AbortController().signal)
    assert.equal(result.outcome, 'SUCCESS', result.reason)
    assert.deepEqual(calls, cobblestone ? ['stone_pickaxe', 'check', 'fill'] : ['check', 'fill'])
  }
})

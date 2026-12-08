import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const REPO = path.resolve(__dirname, '..', '..')

describe('Wave 30 Nether: fortress 274x loop fix & iron_pickaxe reserve across fortress/bastion', () => {
  it('W30-1a: fortress/sweep.ts expands to 4th ring then emits exhausted:true, and stages/nether.ts breaks 0.01s fortress spin', () => {
    const sweepSrc = fs.readFileSync(path.join(REPO, 'daemon/src/fortress/sweep.ts'), 'utf8')
    assert.match(sweepSrc, /const maxRing = Math\.min\(4, Math\.max\(3, Number\(plan\.maxRing\) \|\| 3\)\)/)
    assert.match(sweepSrc, /plan\.maxRing = 4/)
    assert.match(sweepSrc, /exhausted = true/)
    assert.match(sweepSrc, /\.\.\.\(exhausted \? \{ exhausted: true \} : \{\}\)/)

    const netherSrc = fs.readFileSync(path.join(REPO, 'daemon/campaign/stages/nether.ts'), 'utf8')
    assert.match(netherSrc, /const ringsExhausted = !!\(f\.detail\?\.search\?\.exhausted\) \|\| \/обошёл регионы в \(трёх\|четырёх\) кольцах\//)
    assert.match(netherSrc, /const instantEmpty = !f\.detail\?\.found && \(Number\(f\.detail\?\.seconds\) \|\| 0\) <= 2 && \(Number\(f\.detail\?\.walked\) \|\| 0\) < 2/)
    assert.match(netherSrc, /if \(ringsExhausted \|\| zeroMoveFortress >= 2\)/)
    assert.match(netherSrc, /throw new Error\(`крепость: поиск исчерпан на месте/)
  })

  it('W30-1b: bastion/run.ts watchDamage swaps iron_pickaxe back to stone_pickaxe on netherrack and preserves iron_pickaxe reserve', async () => {
    const { watchDamage, closeRun } = require('../src/bastion/run')
    const ironPick = { name: 'iron_pickaxe', type: 1, maxDurability: 250, durabilityUsed: 220 }
    const stonePick = { name: 'stone_pickaxe', type: 2, maxDurability: 131, durabilityUsed: 0 }
    let items: any[] = [ironPick, stonePick]
    const equipped: string[] = []
    const dugWith: Array<{ block: string, hand: string, reserve: any }> = []
    const bot: any = {
      health: 20,
      heldItem: ironPick,
      entity: { id: 1, position: { x: 0, y: 64, z: 0 } },
      entities: {},
      inventory: { items: () => items },
      _client: { on() {}, removeListener() {} },
      on() {},
      removeListener() {},
      equip: async (it: any) => { bot.heldItem = it; equipped.push(it.name) },
      dig: async (block: any) => {
        dugWith.push({ block: block.name, hand: bot.heldItem?.name, reserve: bot._ndBastionSearchReserve })
      }
    }
    const bx: any = {
      session: { bot, mcData: {} },
      bot,
      st: { pred: new Map(), gold: new Map(), hurts: [] },
      t0: Date.now()
    }
    watchDamage(bx)
    try {
      // Simulate D.digCell equipping iron_pickaxe before digging netherrack
      bot.heldItem = ironPick
      await bot.dig({ name: 'netherrack', hardness: 0.4, material: 'mineable/pickaxe' })
      assert.equal(dugWith[0].hand, 'stone_pickaxe', 'must switch off iron_pickaxe to stone_pickaxe for netherrack')
      assert.equal(dugWith[0].reserve, true, 'must set _ndBastionSearchReserve=true so tools.ts respects _ndToolFilter')

      // Gold block MUST still allow iron_pickaxe
      bot.heldItem = ironPick
      await bot.dig({ name: 'gold_block', hardness: 3, material: 'mineable/pickaxe' })
      assert.equal(dugWith[1].hand, 'iron_pickaxe', 'must keep iron_pickaxe for gold_block')

      // When stone_pickaxe is gone and iron_pickaxe has <=36 durability left (250-220=30), refuse digging blackstone
      items = [ironPick]
      bot.heldItem = ironPick
      await assert.rejects(
        () => bot.dig({ name: 'blackstone', hardness: 1.5, material: 'mineable/pickaxe' }),
        /BASTION_SEARCH_SUPPLY/
      )
      assert.equal(bx.st.supplyNeeded, true, 'must signal supplyNeeded instead of breaking last iron_pickaxe on blackstone')
    } finally {
      closeRun(bx)
    }
  })

  it('W30-1c: fortress/scout.ts and fortress/legs.ts enable iron_pickaxe search reserve by default (ND_BASTION_SEARCH_RESERVE !== "0")', () => {
    const scoutSrc = fs.readFileSync(path.join(REPO, 'daemon/src/fortress/scout.ts'), 'utf8')
    const legsSrc = fs.readFileSync(path.join(REPO, 'daemon/src/fortress/legs.ts'), 'utf8')
    assert.match(scoutSrc, /const reserveOn = process\.env\.ND_BASTION_SEARCH_RESERVE !== '0'/)
    assert.match(scoutSrc, /bot\._ndToolFilter = makeBastionSearchToolFilter\(bot, session\.mcData, filter0\)/)
    assert.match(legsSrc, /if \(process\.env\.ND_BASTION_SEARCH_RESERVE !== '0'\)/)
  })
})

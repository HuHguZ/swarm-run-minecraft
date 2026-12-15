import { Vec3 } from 'vec3'
import { blockOnRay, eyeOf } from '../pick'
import { handTerrain } from './safety'
import type { CellCategory, CellSample, NavWorldView } from './types'

export interface MineflayerBlockLike {
  readonly type?: number
  readonly name?: string
  readonly boundingBox?: string
  readonly hardness?: number
  readonly shapes?: readonly (readonly number[])[]
}

export interface MineflayerBotLike {
  readonly entity?: { readonly position: Vec3 } | null
  readonly game?: { readonly dimension?: unknown }
  readonly pathfinder?: { readonly movements?: {
    readonly blocksCantBreak?: ReadonlySet<number>
    readonly scafoldingBlocks?: readonly number[]
    countScaffoldingItems?(): number
  } }
  blockAt(point: Vec3, extraInfos?: boolean): MineflayerBlockLike | null | undefined
}

const AIR_NAMES = new Set(['air', 'cave_air', 'void_air'])
const LAVA_NAMES = new Set(['lava', 'flowing_lava'])
const WATER_NAMES = new Set(['water', 'flowing_water', 'bubble_column'])
const FIRE_NAMES = new Set(['fire', 'soul_fire'])
const HAZARD_NAMES = new Set(['magma_block', 'campfire', 'soul_campfire', 'sweet_berry_bush', 'cactus', 'wither_rose', 'cobweb'])
const CLIMBABLE_NAMES = new Set(['ladder', 'vine', 'weeping_vines', 'weeping_vines_plant', 'twisting_vines', 'twisting_vines_plant', 'scaffolding'])
const FALLING_NAMES = new Set([
  'gravel', 'sand', 'red_sand', 'suspicious_sand', 'suspicious_gravel',
  'anvil', 'chipped_anvil', 'damaged_anvil', 'pointed_dripstone', 'dragon_egg'
])

const DEFAULT_HARDNESS: Readonly<Record<string, number>> = {
  obsidian: 50,
  crying_obsidian: 50,
  respawn_anchor: 50,
  ancient_debris: 30,
  bedrock: Infinity,
  cobbled_deepslate: 3.5,
  deepslate: 3,
  nether_bricks: 2,
  cobblestone: 2,
  blackstone: 1.5,
  polished_blackstone: 2,
  polished_blackstone_bricks: 1.5,
  cracked_polished_blackstone_bricks: 1.5,
  basalt: 1.25,
  stone: 1.5,
  netherrack: 0.4,
  soul_sand: 0.5,
  soul_soil: 0.5,
  dirt: 0.5,
  gravel: 0.6,
  sand: 0.5
}

export function classifyBlock(name: string, boundingBox?: string): CellCategory {
  if (LAVA_NAMES.has(name)) return 'lava'
  if (WATER_NAMES.has(name)) return 'water'
  if (FIRE_NAMES.has(name)) return 'fire'
  if (HAZARD_NAMES.has(name)) return 'hazard'
  if (CLIMBABLE_NAMES.has(name)) return 'climbable'
  if (FALLING_NAMES.has(name) || name.endsWith('_concrete_powder')) return 'falling'
  if (AIR_NAMES.has(name) || boundingBox === 'empty') return 'air'
  return 'solid'
}

export function estimateHardness(name: string, observed?: number): number {
  if (typeof observed === 'number' && Number.isFinite(observed)) return observed
  const known = DEFAULT_HARDNESS[name]
  if (known !== undefined) return known
  if (AIR_NAMES.has(name) || LAVA_NAMES.has(name) || WATER_NAMES.has(name) || FIRE_NAMES.has(name)) return 0
  return 1.5
}

export function sampleBlock(raw: MineflayerBlockLike | null | undefined): CellSample | null {
  if (!raw?.name) return null
  const { name } = raw
  const category = classifyBlock(name, raw.boundingBox)
  const empty = raw.boundingBox === 'empty' || ['air', 'lava', 'water', 'fire'].includes(category)
  const shape = !empty && raw.shapes?.length === 1 && raw.shapes[0]
  const partial = shape && shape[0] === 0 && shape[2] === 0 && shape[3] === 1 && shape[5] === 1 &&
    shape[4] >= 0.5 && shape[4] < 1
  return { name, category, boundingBox: empty ? 'empty' : 'block',
    ...(partial ? { supportHeight: shape[4] } : {}),
    hardness: estimateHardness(name, raw.hardness), climbable: category === 'climbable' }
}

// Неизвестный чанк останавливает луч.
const opaque = { boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]] }

// Если за нашей же заплаткой теперь ничего не видно, следующий поиск
// не должен повторно вскрывать источник. Помним лишь подтверждённые
// блоки, отдельно для бота и измерения, до видимой смены материала.
const lavaPlugs = new WeakMap<MineflayerBotLike, Map<string, string>>()
const plugKey = (bot: MineflayerBotLike, x: number, y: number, z: number) => `${bot.game?.dimension}:${x},${y},${z}`

export function rememberLavaPlug(bot: MineflayerBotLike, at: Vec3, material: string): void {
  let plugs = lavaPlugs.get(bot)
  if (!plugs) lavaPlugs.set(bot, plugs = new Map())
  plugs.set(plugKey(bot, at.x, at.y, at.z), material)
}

export function createMineflayerWorldView(bot: MineflayerBotLike, allowHandDig = false): NavWorldView {
  const tools = allowHandDig && require('../tools') as {
    breakable(block: MineflayerBlockLike): boolean
    digMs(bot: MineflayerBotLike, block: MineflayerBlockLike, item: null): number
  }
  const reader = (rawAt: (p: Vec3) => MineflayerBlockLike | null | undefined) => ({
    rawAt,
    blockAt(p: Vec3) {
      const b = rawAt(p)
      return !b || (b.boundingBox === 'block' && !b.shapes?.length) ? opaque : b
    }
  })
  const live = reader(p => bot.blockAt(p, false))
  function observe(ray: typeof live, eye: Vec3, x: number, y: number, z: number): CellSample | null {
    // У пола целимся в верх, иначе луч раньше встретит собственную опору.
    const delta = new Vec3(x + 0.5, y + (eye.y - y > 2 ? 0.999 : 0.25), z + 0.5).minus(eye)
    const len = delta.norm()
    let hit = len > 0 && blockOnRay(ray, eye, delta.scaled(1 / len), len)
    // Собственный потолок заслоняет центр соседней плитки. Проверяем
    // видимую снизу грань прямо над открытым проёмом.
    if (hit && eye.y < y && hit.pos.y === y && (hit.pos.x !== x || hit.pos.z !== z)) {
      const underside = new Vec3(x + 0.5, y + 0.001, z + 0.5).minus(eye)
      const distance = underside.norm()
      hit = blockOnRay(ray, eye, underside.scaled(1 / distance), distance)
    }
    // Собственный уступ может закрыть центр нижней ступени. Проверяем
    // дальнюю часть той же верхней грани вторым лучом до чтения клетки.
    const down = hit && hit.pos.y > y && eye.y - y > 2
    // У высокого уступа луч к центру следующего куба часто заканчивается
    // на нижнем кубе той же стены. Проверяем ближнюю грань верхнего куба
    // из тех же глаз. За сплошной стеной по-прежнему ничего не читаем.
    const up = hit && eye.y < y && hit.pos.y < y && hit.pos.x === x && hit.pos.z === z
    if (down || up) {
      const span = Math.max(Math.abs(delta.x), Math.abs(delta.z))
      if (span > 0.5) {
        const shift = (down ? 0.499 : -0.499) / span
        const edge = delta.offset(delta.x * shift, 0, delta.z * shift)
        const distance = edge.norm()
        hit = blockOnRay(ray, eye, edge.scaled(1 / distance), distance)
      }
    }
    // Вдоль стены ближний блок закрывает центры дальних, хотя лицевая
    // грань по-прежнему видна. Не принимаем такую стену за цепочку поворотов.
    if (hit && (hit.pos.x !== x || hit.pos.z !== z)) {
      const shiftX = hit.pos.x === x && Math.abs(delta.x) > 0.5
      const shiftZ = hit.pos.z === z && Math.abs(delta.z) > 0.5
      if (shiftX || shiftZ) {
        const face = delta.offset(shiftX ? -Math.sign(delta.x) * 0.499 : 0, 0,
          shiftZ ? -Math.sign(delta.z) * 0.499 : 0)
        const distance = face.norm()
        hit = blockOnRay(ray, eye, face.scaled(1 / distance), distance)
      }
    }
    if (hit && (hit.pos.x !== x || hit.pos.y !== y || hit.pos.z !== z)) return null
    const raw = ray.rawAt(new Vec3(x, y, z))
    const sample = sampleBlock(raw)
    // У сессии уже есть единый список защищённых блоков (портал, золото, сундуки).
    if (!sample || !raw) return null
    if (raw.type != null && bot.pathfinder?.movements?.blocksCantBreak?.has(raw.type)) return { ...sample, noDig: true }
    const plugs = lavaPlugs.get(bot)
    if (plugs?.size) {
      const key = plugKey(bot, x, y, z)
      if (plugs.get(key) === sample.name) return { ...sample, noDig: true }
      plugs.delete(key)
    }
    // prismarine-block.digTime учитывает материал/добываемость, эффекты,
    // воду и положение игрока. Нет данных — нет разрешения копать рукой.
    if (tools && handTerrain(sample.name) && tools.breakable(raw)) {
      return { ...sample, handDigMs: tools.digMs(bot, raw, null) }
    }
    return sample
  }
  return {
    blockAt(x, y, z) {
      return bot.entity ? observe(live, eyeOf(bot), Math.floor(x), Math.floor(y), Math.floor(z)) : null
    },
    snapshot() {
      const eye = bot.entity && eyeOf(bot)
      const cells = new Map<string, CellSample | null>()
      // Лучи к разным целям многократно проходят через те же кубы.
      // Переиспользуем их геометрию только внутри одного поиска. Доступ
      // к результату наблюдения по-прежнему требует своего свободного луча.
      const geometry = new Map<number, Map<number, Map<number, MineflayerBlockLike | null>>>()
      const ray = reader(p => {
        let level = geometry.get(p.y)
        if (!level) geometry.set(p.y, level = new Map())
        let row = level.get(p.x)
        if (!row) level.set(p.x, row = new Map())
        let b = row.get(p.z)
        if (b === undefined) {
          b = live.rawAt(p) ?? null
          row.set(p.z, b)
        }
        return b
      })
      return { blockAt(x, y, z) {
        if (!eye) return null
        x = Math.floor(x); y = Math.floor(y); z = Math.floor(z)
        const key = `${x},${y},${z}`
        const seen = cells.get(key)
        if (seen !== undefined) return seen
        const sample = observe(ray, eye, x, y, z)
        cells.set(key, sample)
        return sample
      } }
    }
  }
}

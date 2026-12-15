// NeuroDown 2.0 — Mini-Baritone core navigation types (strict TypeScript / tsconfig.core.json).
// Pure data structures shared across Overworld, Nether, and Endgame path planning & safety verification.

export interface Vec3Like {
  readonly x: number
  readonly y: number
  readonly z: number
}

export type NavDimension = 'overworld' | 'the_nether' | 'the_end'

export type NavStepKind =
  | 'walk'
  | 'stepUp'
  | 'descend'
  | 'pillar'
  | 'reveal' // вскрыть видимую стену с места и осмотреть опору, не переходя в to
  | 'tunnel'
  | 'bridge'
  | 'swim'
  | 'stairs'

export interface SafetyInvariants {
  /** Maximum safe vertical drop in blocks (e.g. 1 on Nether high roof, 2 in corridors, 3 in safe Overworld). */
  readonly maxDrop: number
  /** Reject transitions landing in, stepping over, or exposing adjacent lava. */
  readonly avoidLava: boolean
  /** Reject transitions landing in or exposing adjacent fire / soul_fire / magma. */
  readonly avoidFire: boolean
  /** Reject digging or entering cells with unsupported falling ceiling blocks (gravel/sand/anvil). */
  readonly checkFallingCeiling: boolean
  /** Minimum pickaxe durability swings that must remain after digging steps (0 = no reserve required). */
  readonly pickReserve: number
  /** Require clear line-of-sight / head clearance along the step (no placing or digging through opaque walls). */
  readonly requireLOS: boolean
}

export interface NavProfile {
  readonly id: string
  readonly dimension: NavDimension
  readonly safety: SafetyInvariants
  readonly allowDig: boolean
  /** Явный допуск на возврат без кирки. Только видимая порода с известным временем копки. */
  readonly allowHandDig?: boolean
  readonly allowPlace: boolean
  /** Ступень на один блок вниз с примеркой к видимой боковой грани. */
  readonly allowBridgeDown?: boolean
  readonly allowSwim: boolean
  /** Цена видимого риска на маршруте. Физические ограничения задаются отдельно. */
  readonly stepCost?: (world: NavWorldView, to: Vec3Like, from: Vec3Like) => number
  readonly maxNodes: number
  readonly timeoutMs: number
}

export interface NavGoal {
  /** sphere — шар XYZ, near с matchY — цилиндр, block — куб. */
  readonly kind: 'block' | 'near' | 'sphere' | 'xz' | 'y' | 'surface' | 'explore'
  /** Для разведки выйти за радиус уже осмотренных точек и текущего старта. */
  readonly views?: readonly Vec3Like[]
  readonly x?: number
  readonly y?: number
  readonly z?: number
  readonly radius: number
  readonly matchY?: boolean
}

export interface NavStep {
  readonly kind: NavStepKind
  readonly from: Vec3Like
  readonly to: Vec3Like
  readonly cost: number
  readonly dig: readonly Vec3Like[]
  readonly handDigMs?: number
  readonly place: readonly Vec3Like[]
}

export interface NavPlan {
  readonly ok: boolean
  readonly goal: NavGoal
  readonly steps: readonly NavStep[]
  readonly totalCost: number
  readonly expanded: number
  readonly reason?: string
}

export type NavOutcomeStatus = 'reached' | 'partial' | 'blocked' | 'aborted' | 'timeout'

export interface NavResult {
  readonly ok: boolean
  readonly status: NavOutcomeStatus
  readonly moved: number
  readonly stepsCompleted: number
  readonly reason?: string
}

export type CellCategory =
  | 'solid'
  | 'air'
  | 'lava'
  | 'water'
  | 'fire'
  | 'falling'
  | 'hazard'
  | 'climbable'

export interface CellSample {
  readonly name: string
  readonly noDig?: boolean
  readonly boundingBox?: 'block' | 'empty'
  readonly category?: CellCategory
  readonly hardness?: number
  /** Верх сплошной горизонтальной опоры ниже целого блока (координата внутри клетки). */
  readonly supportHeight?: number
  /** Время разбивания пустой рукой в текущих условиях, только для разрешённой породы. */
  readonly handDigMs?: number
  readonly climbable?: boolean
}

export interface NavWorldView {
  /** null = неизвестно, включая закрытые от глаз и незагруженные клетки. */
  blockAt(x: number, y: number, z: number): CellSample | null
  /** Только на один синхронный поиск. Исполнитель всегда проверяет свежие данные. */
  snapshot?(): NavWorldView
}

export interface TransitionCheck {
  readonly ok: boolean
  readonly reason?: string
  readonly drop: number
  readonly digCount: number
  readonly handDigMs?: number
}

export const DEFAULT_PROFILES: Record<
  'overworldSafe' | 'netherTunnel' | 'fortressBridge' | 'waterEscape' | 'nether_cliff_safe' | 'nether_covered',
  NavProfile
> = {
  overworldSafe: {
    id: 'overworld-safe',
    dimension: 'overworld',
    safety: { maxDrop: 3, avoidLava: true, avoidFire: true, checkFallingCeiling: true, pickReserve: 0, requireLOS: true },
    allowDig: true,
    allowPlace: true,
    allowSwim: true,
    maxNodes: 4000,
    timeoutMs: 250
  },
  netherTunnel: {
    id: 'nether-tunnel',
    dimension: 'the_nether',
    safety: { maxDrop: 1, avoidLava: true, avoidFire: true, checkFallingCeiling: true, pickReserve: 24, requireLOS: true },
    allowDig: true,
    allowPlace: true,
    allowSwim: false,
    maxNodes: 4000,
    timeoutMs: 250
  },
  fortressBridge: {
    id: 'fortress-bridge',
    dimension: 'the_nether',
    safety: { maxDrop: 1, avoidLava: true, avoidFire: true, checkFallingCeiling: false, pickReserve: 16, requireLOS: true },
    allowDig: false,
    allowPlace: true,
    allowSwim: false,
    maxNodes: 2500,
    timeoutMs: 180
  },
  waterEscape: {
    id: 'water-escape',
    dimension: 'overworld',
    safety: { maxDrop: 3, avoidLava: true, avoidFire: true, checkFallingCeiling: true, pickReserve: 0, requireLOS: true },
    allowDig: true,
    allowPlace: false,
    allowSwim: true,
    maxNodes: 2000,
    timeoutMs: 150
  },
  nether_cliff_safe: {
    id: 'nether-cliff-safe',
    dimension: 'the_nether',
    safety: { maxDrop: 2, avoidLava: true, avoidFire: true, checkFallingCeiling: true, pickReserve: 16, requireLOS: true },
    allowDig: false,
    allowPlace: true,
    allowSwim: false,
    maxNodes: 3000,
    timeoutMs: 200
  },
  nether_covered: {
    id: 'nether-covered',
    dimension: 'the_nether',
    safety: { maxDrop: 2, avoidLava: true, avoidFire: true, checkFallingCeiling: true, pickReserve: 24, requireLOS: true },
    allowDig: true,
    allowPlace: true,
    allowSwim: false,
    maxNodes: 4000,
    timeoutMs: 250
  }
}

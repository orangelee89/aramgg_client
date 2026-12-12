import type { SupportedDataLocale } from './ipc-contract.ts'

export const MAX_LIVE_ADVISOR_OWNED_AUGMENTS = 5

export type LiveAdvisorStorageMode = 'safeStorage' | 'plain-fallback' | 'none'

export interface LiveAdvisorKeyStatus {
  configured: boolean
  maskedKey: string | null
  encryptionAvailable: boolean
  storageMode: LiveAdvisorStorageMode
  apiOrigin: string
}

/** fork：选海克斯时是否自动分析（默认关，手动点悬浮按钮分析）。 */
export const LIVE_ADVISOR_AUTO_ANALYZE_STORE_KEY = 'liveAdvisor.autoAnalyze'
/** fork：阵亡时是否自动分析并弹出局内速查（默认关）。 */
export const LIVE_ADVISOR_DEATH_POPUP_STORE_KEY = 'liveAdvisor.deathPopup'

/** fork：局内展示开关。 */
export interface LiveAdvisorInGamePrefs {
  /** fork：true = 本机计算（不耗额度），false = 上游线上服务（默认；没有 Key 时自动用本机计算） */
  localEngine: boolean
  /** 海克斯卡片出现时自动分析一次（默认关） */
  autoAnalyze: boolean
  /** 阵亡时自动分析并弹出局内速查（默认关） */
  deathPopup: boolean
  /** 对局中在左上角显示「实时决策」按钮 */
  inGameButton: boolean
}

export interface LiveAdvisorKeyStatusResult {
  success: boolean
  data?: LiveAdvisorKeyStatus
  error?: string
  errorCode?: LiveAdvisorErrorCode
}

export type LiveAdvisorPhase = 'early' | 'mid' | 'late'
export type LiveAdvisorAdvantage = 'ahead' | 'even' | 'behind'
export type LiveAdvisorMode = 'both' | 'augments' | 'items'
export type LiveAdvisorSnapshotSource = 'live-client' | 'champ-select' | 'fallback' | 'sample'
export type LiveAdvisorSamplePreset = 'high-heal' | 'heavy-ap-cc' | 'heavy-shield' | 'heavy-frontline'

export interface LiveAdvisorGameState {
  gameTimeSeconds?: number
  phase?: LiveAdvisorPhase
  advantage?: LiveAdvisorAdvantage
  killsDiff?: number
}

export interface LiveAdvisorRequestInput {
  myChampion: number
  allyChampions?: number[]
  enemyChampions?: number[]
  myAugments?: number[]
  candidateAugments?: number[]
  myItems?: number[]
  enemyKeyItems?: number[]
  gold?: number
  gameState?: LiveAdvisorGameState
  options?: {
    mode?: LiveAdvisorMode
    maxNextItems?: number
  }
}

/**
 * fork：推荐来源开关。local = 本机用公式和本地数据计算；online = 上游作者服务器（默认）。
 * 选了 online 但没有 Key、或线上请求失败时，仍会自动用本机计算。
 */
export type LiveAdvisorSource = 'local' | 'online'
export const LIVE_ADVISOR_SOURCE_STORE_KEY = 'liveAdvisor.source'
export const DEFAULT_LIVE_ADVISOR_SOURCE: LiveAdvisorSource = 'online'
export const normalizeLiveAdvisorSource = (value: unknown): LiveAdvisorSource =>
  value === 'online' || value === 'local' ? value : DEFAULT_LIVE_ADVISOR_SOURCE

export interface LiveAdvisorCombatant {
  championId: number | null
  level: number
  itemIds: number[]
  kills: number
}

/**
 * fork：本地计算用的逐人战斗快照（每个敌人的等级和装备、自己的面板）。
 * 只在本机使用，不会放进发给线上服务的 request。
 */
export interface LiveAdvisorCombatSnapshot {
  me: {
    level: number
    itemIds: number[]
    armor: number | null
    magicResist: number | null
    maxHealth: number | null
    attackDamage: number | null
    abilityPower: number | null
    /** 自己这局的死亡数；读不到时为 null */
    deaths?: number | null
  }
  /** 队友（不含自己）的平均死亡数，用来判断「我是不是死得比别人多」 */
  allyAverageDeaths?: number | null
  enemies: LiveAdvisorCombatant[]
}

export interface LiveAdvisorMatchSnapshot {
  source: LiveAdvisorSnapshotSource
  capturedAt: number
  locale: SupportedDataLocale
  request: LiveAdvisorRequestInput
  combat?: LiveAdvisorCombatSnapshot
  summary: {
    myChampionId: number
    myChampionName: string | null
    allyCount: number
    enemyCount: number
    myItemCount: number
    enemyItemCount: number
    myAugmentCount: number
    candidateAugmentCount: number
    gold: number | null
    gameTimeSeconds: number | null
    killsDiff: number | null
  }
}

export interface LiveAdvisorSnapshotResult {
  success: boolean
  data?: LiveAdvisorMatchSnapshot | null
  error?: string
}

export interface LiveAdvisorAnalyzeOptions {
  fallbackChampionId?: number | null
  useSampleMatch?: boolean
  samplePreset?: LiveAdvisorSamplePreset
  mode?: LiveAdvisorMode
  maxNextItems?: number
  candidateAugmentsOverride?: number[]
}

export type LiveAdvisorTrigger = 'match-start' | 'death' | 'respawn' | 'augments' | 'manual'

export interface LiveAdvisorSessionUpdate {
  revision: number
  snapshot: LiveAdvisorMatchSnapshot | null
  trigger: LiveAdvisorTrigger | null
  analyzing: boolean
  result: LiveAdvisorAnalyzeResult | null
}

export interface LiveAdvisorRecapDecision {
  trigger: 'death' | 'augments' | 'manual'
  gameTimeSeconds: number | null
  gold: number | null
  killsDiff: number | null
  item: { id?: number | null; name: string; reason: string | null } | null
  augment: { id?: number | null; name: string; iconUrl?: string | null; rarity?: string | null; reason: string | null } | null
  pickedAugmentId: number | null
}

export interface LiveAdvisorRecap {
  championId: number
  championName: string | null
  endedAt: number
  durationSeconds: number | null
  outcome: 'victory' | 'defeat' | 'unknown'
  kills: number | null
  deaths: number | null
  assists: number | null
  itemIds: number[]
  augments: { id: number; name: string | null; iconUrl?: string | null; rarity?: string | null }[]
  enemyThreats?: string[]
  enemyAdShare?: number | null
  enemyApShare?: number | null
  timeline: { trigger: Exclude<LiveAdvisorTrigger, 'manual'>; gameTimeSeconds: number; candidateCount: number }[]
  lastAdvice: { item: string | null; augment: string | null } | null
  decisions?: LiveAdvisorRecapDecision[]
}

export interface LiveAdvisorQuotaInfo {
  creditsCost: number | null
  creditsUsedToday: number | null
  creditsDaily: number | null
  creditsRemaining: number | null
  bonusCreditsRemaining: number | null
  creditSource: string | null
  advisorTier: 'personal_limited' | 'paid_unlocked' | string | null
  remaining1m: number | null
  remaining10m: number | null
  retryAfterSeconds: number | null
}

export interface LiveAdvisorAugmentCandidate {
  query?: string
  found: boolean
  id: number | null
  name: string
  rarity: string | null
  iconUrl: string | null
  totalScore: number
  verdict: 'best' | 'strong' | 'situational' | 'skip' | 'unknown'
  stats: {
    rank: number | null
    tier: number | null
    winRatePercent: number | null
    games: number | null
  } | null
  breakdown: {
    baseline: number
    synergyWithOwned: number
    matchupAdjustment: number
  }
  matchedTrios: Array<{
    augments: string[]
    winRatePercent: number | null
    games: number
  }>
  reasons: string[]
  warnings: string[]
}

export interface LiveAdvisorNextItem {
  id: number
  name: string
  iconUrl: string | null
  priceTotal: number | null
  priority: 'urgent_counter' | 'counter' | 'core' | 'situational'
  score: number
  tags: string[]
  reasons: string[]
  componentTip?: {
    id: number
    name: string
    iconUrl: string | null
    priceTotal: number | null
    reason: string
  }
}

export interface LiveAdvisorBootsRecommendation {
  id: number
  name: string
  iconUrl: string | null
  alreadyOwned: boolean
  ownedBootsId: number | null
  note: string
}

export interface LiveAdvisorResponse {
  meta: {
    locale: string
    gamePatch: string | null
    publicPatch: string | null
    dataVersion: string | null
    engineVersion: string
    confidence: 'high' | 'medium' | 'low'
    phase: LiveAdvisorPhase
    advantage: LiveAdvisorAdvantage
    latencyMs: number
    unresolvedChampions?: string[]
  }
  champion: {
    id: number
    name: string
    alias: string
    damageType: 'ad' | 'ap' | 'hybrid' | 'tank'
  }
  matchSummary: {
    enemyProfile: {
      sampleSize: number
      adShare: number
      apShare: number
      tankCount: number
      highHealCount: number
      heavyShieldCount: number
      burstThreat: 'high' | 'medium' | 'low'
      threats: string[]
    }
    allyProfile: {
      sampleSize: number
      hasFrontline: boolean
      adShare: number
      apShare: number
      gaps: string[]
    }
    matchedBuildPath: {
      tag: string
      winRatePercent: number | null
      games: number | null
      fitReason: string
    } | null
  }
  augmentRecommendation?: {
    bestId: number | null
    candidates: LiveAdvisorAugmentCandidate[]
  }
  itemRecommendation?: {
    nextItems: LiveAdvisorNextItem[]
    bootsRecommendation: LiveAdvisorBootsRecommendation | null
  }
  sourceUrl: string
}

export type LiveAdvisorErrorCode =
  | 'missing_api_key'
  | 'invalid_api_key_format'
  | 'invalid_api_key'
  | 'missing_champion'
  | 'live_match_unavailable'
  | 'analysis_in_progress'
  | 'quota_exceeded'
  | 'rate_limited'
  | 'advisor_rate_limit_unavailable'
  | 'service_unavailable'
  | 'bad_request'
  | 'network_error'
  | 'request_timeout'
  | 'upstream_error'

export interface LiveAdvisorAnalyzeResult {
  success: boolean
  data?: LiveAdvisorResponse
  snapshot?: LiveAdvisorMatchSnapshot
  quota?: LiveAdvisorQuotaInfo
  httpStatus?: number
  transport?: 'configured-proxy' | 'environment-settings' | 'system-network' | 'direct' | 'injected'
  serverTiming?: string | null
  errorCode?: LiveAdvisorErrorCode
  error?: string
}

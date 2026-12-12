/**
 * fork：把本机已有的海克斯大乱斗对局上传到 fork 自己的收集端（Cloudflare Worker，源码在 cloud/match-collector）。
 * 用途是统计海克斯之间的搭配胜率、校准本地智能推荐，以及之后的黑名单功能。
 *
 * 和上游的战绩上传流水线完全独立：不复用它的队列、接口和通道判断，也不向上游服务器发送任何内容。
 *
 * 上传：英雄、装备、海克斯、KDA、胜负、时长、版本号、对局日期、模式变体，
 *       以及接口给出的数值统计（各类伤害、承伤、治疗、金币、等级、召唤师技能等）。
 *       每位玩家的 PUUID（用户明确要求：黑名单功能要靠它认人，也用来把同一个人的多局归到一起）和所在大区。
 * 不上传：玩家名 / Riot ID、召唤师 ID、对局原始 ID（对局只发「平台 + 对局 ID」的 SHA-256，用于去重）。
 *
 * 本文件不依赖 Electron，开关、地址、存档路径都由调用方传入，方便单测。
 */
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import type { StoredMatchHistoryGame } from './types.ts'

export const FORK_COLLECTOR_STORE_KEY = 'banma.shareMatchData'
export const FORK_COLLECTOR_STATE_FILE = 'fork-collector-v1.json'

/**
 * 上传节奏（用户要求，不用每局都传）：app 启动后第一次空闲时传一次，之后最多每小时一次；
 * 上一次因为网络等原因失败时，十分钟后可以再试。节奏只记在内存里，所以每次启动都会先传一次。
 */
export const FORK_COLLECTOR_INTERVAL_MS = 60 * 60 * 1000
export const FORK_COLLECTOR_RETRY_MS = 10 * 60 * 1000
export interface ForkCollectorSchedule {
  lastRunAt: number | null
  lastFailed: boolean
}
export const isForkCollectorDue = (schedule: ForkCollectorSchedule, now: number): boolean =>
  schedule.lastRunAt == null
  || now - schedule.lastRunAt >= (schedule.lastFailed ? FORK_COLLECTOR_RETRY_MS : FORK_COLLECTOR_INTERVAL_MS)
const MAYHEM_QUEUE_ID = 2400
// 带满数值统计时一局约 10KB，10 局一批远低于收集端 256KB 的上限。
const BATCH_SIZE = 10
const DEFAULT_MAX_BATCHES = 10
const REQUEST_TIMEOUT_MS = 10_000
const MAX_REMEMBERED_HASHES = 50_000

/**
 * 允许带出去的数值统计（白名单）。键名沿用对局接口的原名，收集端按同一份名单校验。
 * spell1Id/spell2Id 是召唤师技能；perk0 是基石符文，perkPrimaryStyle/perkSubStyle 是主系和副系。
 * 接口里没有的字段会自动跳过，所以名单可以放宽：对局过后就没法再补，宁可先多存。
 */
export const FORK_COLLECTOR_STAT_KEYS = [
  'totalDamageDealtToChampions', 'physicalDamageDealtToChampions', 'magicDamageDealtToChampions',
  'trueDamageDealtToChampions', 'totalDamageTaken', 'physicalDamageTaken', 'magicDamageTaken', 'trueDamageTaken',
  'damageSelfMitigated', 'totalHeal', 'totalHealsOnTeammates', 'totalDamageShieldedOnTeammates', 'timeCCingOthers',
  'goldEarned', 'champLevel', 'totalMinionsKilled', 'damageDealtToTurrets', 'doubleKills', 'tripleKills',
  'quadraKills', 'pentaKills', 'largestKillingSpree', 'totalTimeSpentDead', 'spell1Id', 'spell2Id',
  // 第二批：金币去向、暴击、控制、推塔、存活、技能释放次数、符文。后面算模型可能用得上，先存下来。
  'goldSpent', 'totalDamageDealt', 'largestCriticalStrike', 'totalTimeCCDealt', 'damageDealtToObjectives',
  'damageDealtToBuildings', 'turretTakedowns', 'inhibitorTakedowns', 'killingSprees', 'largestMultiKill',
  'longestTimeSpentLiving', 'timePlayed', 'champExperience', 'totalUnitsHealed', 'itemsPurchased',
  'consumablesPurchased', 'spell1Casts', 'spell2Casts', 'spell3Casts', 'spell4Casts', 'summoner1Casts',
  'summoner2Casts', 'perk0', 'perkPrimaryStyle', 'perkSubStyle',
] as const
const STAT_FALLBACK_KEYS: Record<string, string> = { spell1Id: 'summoner1Id', spell2Id: 'summoner2Id' }
/** 从对局接口原始数据里要保留的字段名（白名单本身加上它们的别名），给战绩服务精简数据时用。 */
export const FORK_COLLECTOR_RAW_STAT_KEYS: readonly string[] = [...FORK_COLLECTOR_STAT_KEYS, ...Object.values(STAT_FALLBACK_KEYS)]

/**
 * 符文在新接口里是嵌套结构（perks.styles[].selections[].perk），老接口是摊平的 perk0 / perkPrimaryStyle。
 * 统一摊平成基石、主系、副系三个数；结构对不上时返回空对象。
 */
export function flattenForkPerks(raw: Record<string, unknown> | null | undefined): Record<string, unknown> {
  if (!raw || typeof raw !== 'object') return {}
  if (raw.perk0 != null || raw.perkPrimaryStyle != null) {
    return { perk0: raw.perk0, perkPrimaryStyle: raw.perkPrimaryStyle, perkSubStyle: raw.perkSubStyle }
  }
  const perks = raw.perks as { styles?: unknown } | null | undefined
  const styles = (Array.isArray(perks?.styles) ? perks.styles : [])
    .filter((style): style is Record<string, unknown> => Boolean(style) && typeof style === 'object')
  if (!styles.length) return {}
  const primary = styles.find((style) => style.description === 'primaryStyle') ?? styles[0]
  const sub = styles.find((style) => style.description === 'subStyle') ?? styles[1]
  const first = Array.isArray(primary.selections) ? primary.selections[0] as { perk?: unknown } | undefined : undefined
  return { perk0: first?.perk, perkPrimaryStyle: primary.style, perkSubStyle: sub?.style }
}
const MAX_STAT_VALUE = 100_000_000
const PUUID_PATTERN = /^[a-zA-Z0-9-]{8,128}$/

/** 从对局接口的原始玩家数据里挑出白名单数值；一个都没有时返回 null。 */
export function collectForkParticipantStats(raw: Record<string, unknown> | null | undefined): Record<string, number> | null {
  if (!raw || typeof raw !== 'object') return null
  const stats: Record<string, number> = {}
  for (const key of FORK_COLLECTOR_STAT_KEYS) {
    const value = raw[key] ?? raw[STAT_FALLBACK_KEYS[key] ?? '']
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) continue
    stats[key] = Math.min(Math.round(value), MAX_STAT_VALUE)
  }
  return Object.keys(stats).length ? stats : null
}

export interface ForkCollectorParticipant {
  team: 100 | 200
  win: boolean
  championId: number
  items: number[]
  augments: number[]
  kills: number
  deaths: number
  assists: number
  /** 玩家的 PUUID；本机记录里没有时不带 */
  puuid?: string
  stats?: Record<string, number>
}

export interface ForkCollectorGame {
  gameHash: string
  patch: string
  queueId: number
  duration: number
  gameDay: string
  /** 大区（例如 NA1），按 PUUID 查人时需要知道在哪个区 */
  platform: string
  /** 模式变体标记（例如带不带某种玩法修改器） */
  mutators: string[]
  /** 是否提前投降结束 */
  earlySurrender: boolean
  /** 0 = 只有基础字段，1 = 带数值统计。收集端同一局只保留更详细的那份 */
  detail: 0 | 1
  participants: ForkCollectorParticipant[]
}

export interface ForkCollectorResult {
  status: 'disabled' | 'idle' | 'uploaded' | 'failed'
  /** 这次确认已入库（或服务器判定不用再传）的对局数 */
  uploaded: number
  /** 还没传完、留到下次的对局数 */
  remaining: number
  error?: string
}

const positiveIds = (values: unknown, limit: number): number[] =>
  (Array.isArray(values) ? values : [])
    .map(Number)
    .filter((id) => Number.isSafeInteger(id) && id > 0 && id <= 999_999)
    .slice(0, limit)
const count = (value: unknown, max: number): number => {
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) && parsed >= 0 ? Math.min(parsed, max) : 0
}

/** 只允许显式 HTTPS；开发时允许本机 HTTP。其他一律视为没配置。 */
export function normalizeCollectorOrigin(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) return ''
  try {
    const url = new URL(value.trim())
    const localHttp = url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1')
    return url.protocol === 'https:' || localHttp ? url.origin : ''
  } catch {
    return ''
  }
}

/**
 * 把本机存的一局转成上传格式。逐个字段挑出来重建（白名单），
 * 所以玩家名这些不在名单里的内容，即使以后本机记录里多了新字段，也不会被带出去。
 * 不是完整的 5v5 海克斯大乱斗、或数据明显不对时返回 null。
 */
export function buildForkCollectorGame(game: StoredMatchHistoryGame): ForkCollectorGame | null {
  if (!game || game.queueId !== MAYHEM_QUEUE_ID) return null
  if (!Number.isSafeInteger(game.gameId) || game.gameId <= 0) return null
  const platform = String(game.platformId ?? '').toUpperCase()
  if (!/^[A-Z0-9-]{2,24}$/.test(platform)) return null
  const patch = /^(\d{1,2}\.\d{1,2})\./.exec(String(game.gameVersion ?? ''))?.[1]
  if (!patch) return null
  const duration = Math.floor(Number(game.gameDuration))
  if (!Number.isFinite(duration) || duration < 180 || duration > 7200) return null
  const createdAt = Number(game.gameCreation)
  if (!Number.isFinite(createdAt) || createdAt <= 0) return null
  // 只保留到「天」，不带具体开局时间。
  const gameDay = new Date(createdAt < 1e11 ? createdAt * 1000 : createdAt).toISOString().slice(0, 10)
  if (!Array.isArray(game.participants) || game.participants.length !== 10) return null

  const participants: ForkCollectorParticipant[] = []
  for (const player of game.participants) {
    if (player.teamId !== 100 && player.teamId !== 200) return null
    if (!Number.isSafeInteger(player.championId) || player.championId <= 0) return null
    // 已存的统计再过一遍白名单，防止本机文件里混进别的键。
    const stats = collectForkParticipantStats(player.stats)
    participants.push({
      team: player.teamId,
      win: player.win === true,
      championId: player.championId,
      items: positiveIds(player.items, 8),
      augments: positiveIds(player.augments, 8),
      kills: count(player.kills, 200),
      deaths: count(player.deaths, 200),
      assists: count(player.assists, 300),
      ...(typeof player.puuid === 'string' && PUUID_PATTERN.test(player.puuid) ? { puuid: player.puuid } : {}),
      ...(stats ? { stats } : {}),
    })
  }
  const teamWins = (team: number) => new Set(participants.filter((player) => player.team === team).map((player) => player.win))
  const blue = teamWins(100)
  const red = teamWins(200)
  if (participants.filter((player) => player.team === 100).length !== 5) return null
  if (blue.size !== 1 || red.size !== 1 || [...blue][0] === [...red][0]) return null

  return {
    gameHash: createHash('sha256').update(`${platform}:${game.gameId}`).digest('hex'),
    patch,
    queueId: MAYHEM_QUEUE_ID,
    duration,
    gameDay,
    platform,
    mutators: (Array.isArray(game.gameModeMutators) ? game.gameModeMutators : [])
      .filter((value): value is string => typeof value === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(value))
      .slice(0, 8),
    earlySurrender: game.participants.some((player) => player.gameEndedInEarlySurrender === true),
    detail: participants.some((player) => player.stats) ? 1 : 0,
    participants,
  }
}

/** 本机「已传过」的记号：带数值统计的版本单独记，这样以后同一局补到了统计还能再传一次。 */
const doneKey = (game: ForkCollectorGame) => (game.detail ? `${game.gameHash}+` : game.gameHash)
const isDone = (done: Set<string>, game: ForkCollectorGame) =>
  done.has(`${game.gameHash}+`) || (!game.detail && done.has(game.gameHash))

async function readDoneHashes(statePath: string): Promise<Set<string>> {
  try {
    const parsed = JSON.parse(await readFile(statePath, 'utf8'))
    return new Set(Array.isArray(parsed?.done) ? parsed.done.filter((hash: unknown) => typeof hash === 'string') : [])
  } catch {
    return new Set()
  }
}

async function writeDoneHashes(statePath: string, done: Set<string>): Promise<void> {
  const list = [...done].slice(-MAX_REMEMBERED_HASHES)
  await writeFile(statePath, JSON.stringify({ schema: 1, done: list }), 'utf8')
}

/**
 * 把还没传过的对局分批传上去。任何一批失败就停，下次后台同步再接着传；
 * 已确认的对局记在 statePath 里，不会重复上传。
 */
export async function drainForkCollector(options: {
  enabled: boolean
  origin: string
  games: StoredMatchHistoryGame[]
  statePath: string
  clientVersion: string
  fetchImpl?: typeof fetch
  maxBatches?: number
}): Promise<ForkCollectorResult> {
  const origin = normalizeCollectorOrigin(options.origin)
  if (!options.enabled || !origin) return { status: 'disabled', uploaded: 0, remaining: 0 }

  const done = await readDoneHashes(options.statePath)
  // 新的先传：最近版本的数据最有用。
  const pending = [...options.games]
    .sort((left, right) => Number(right.gameCreation) - Number(left.gameCreation))
    .map(buildForkCollectorGame)
    .filter((game): game is ForkCollectorGame => game != null && !isDone(done, game))
  if (!pending.length) return { status: 'idle', uploaded: 0, remaining: 0 }

  const send = options.fetchImpl ?? fetch
  const maxBatches = Math.max(1, options.maxBatches ?? DEFAULT_MAX_BATCHES)
  let uploaded = 0
  let error: string | undefined
  for (let index = 0; index < pending.length && index / BATCH_SIZE < maxBatches; index += BATCH_SIZE) {
    const batch = pending.slice(index, index + BATCH_SIZE)
    try {
      const response = await send(`${origin}/v1/matches`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ schema: 1, clientVersion: options.clientVersion, games: batch }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
      if (!response.ok) {
        error = `HTTP ${response.status}`
        break
      }
      const result = await response.json() as { accepted?: unknown; rejected?: unknown }
      const sent = new Map(batch.map((game) => [game.gameHash, game]))
      // accepted = 已入库；rejected = 服务器说格式不对，重传也没用。两种都不用再传。
      const confirmed = [result.accepted, result.rejected]
        .flatMap((list) => (Array.isArray(list) ? list : []))
        .filter((hash): hash is string => typeof hash === 'string' && sent.has(hash))
      if (!confirmed.length) {
        error = 'empty acknowledgement'
        break
      }
      confirmed.forEach((hash) => done.add(doneKey(sent.get(hash)!)))
      uploaded += confirmed.length
      await writeDoneHashes(options.statePath, done)
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause)
      break
    }
  }
  const remaining = pending.filter((game) => !isDone(done, game)).length
  return {
    status: error && uploaded === 0 ? 'failed' : 'uploaded',
    uploaded,
    remaining,
    ...(error ? { error } : {}),
  }
}

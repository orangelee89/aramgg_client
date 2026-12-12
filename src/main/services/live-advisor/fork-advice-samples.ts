/**
 * fork：把实时决策的「当时的局面（输入）+ 得到的建议（输出）」成对记下来，
 * 回到大厅后上传到 fork 自己的收集端，用来对照上游的结果校准本地智能推荐（背答案）。
 *
 * - 每条都标明来源，方便日后区分：upstream = 原作者的线上服务；banma = 斑马本机计算。
 *   本机计算是因为线上出问题才顶上的（比如额度用完），fallback 里写原因。
 * - 只记正常对局里真实发生的分析（用户自己点的或自己开的自动分析），不额外发请求。
 * - 输入按白名单重建：英雄、装备、海克斯、金币、时间等数字，以及本机算出的敌方等级/装备/击杀。
 *   里面没有玩家名、PUUID、API Key。
 * - 输出原样保留结构（评分、理由、标签等），只去掉图标地址和来源链接，并限制大小。
 * - 对局只带和战绩上传相同的对局哈希（平台 + 对局 ID 的 SHA-256），用来把建议和这局的结果对上；
 *   对局 ID 原文只留在本机的待传文件里，不上传。
 * - 由「斑马设置 → 分享对局数据」控制；本模块不依赖 Electron。
 */
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { LiveAdvisorCombatSnapshot, LiveAdvisorRequestInput } from '../../../shared/live-advisor-types.ts'
import { normalizeCollectorOrigin } from '../match-history/fork-collector.ts'

export const FORK_ADVICE_SAMPLES_FILE = 'fork-advice-samples-v1.json'
/** 本机最多攒多少条没传的；超过丢最旧的。 */
const MAX_PENDING_SAMPLES = 300
const BATCH_SIZE = 10
const REQUEST_TIMEOUT_MS = 10_000
/** 这局的战绩还没同步到本机时最多等多久；过了就不带对局哈希直接传。 */
const GAME_HASH_WAIT_MS = 24 * 60 * 60 * 1000
/** 一条样本（输入 + 输出）JSON 的大小上限，和收集端一致。 */
export const FORK_ADVICE_MAX_SAMPLE_BYTES = 48 * 1024

const MAX_JSON_DEPTH = 8
const MAX_JSON_ARRAY = 40
const MAX_JSON_KEYS = 60
const MAX_JSON_STRING = 600
const JSON_KEY_PATTERN = /^[A-Za-z0-9_]{1,40}$/
/** 对分析没用的字段：图标地址、来源链接。 */
const DROPPED_JSON_KEYS = new Set(['iconUrl', 'sourceUrl'])

export interface ForkAdviceSampleRequest {
  myChampion: number
  allyChampions: number[]
  enemyChampions: number[]
  myAugments: number[]
  candidateAugments: number[]
  myItems: number[]
  enemyKeyItems: number[]
  gold?: number
  gameState?: { gameTimeSeconds?: number; phase?: string; advantage?: string; killsDiff?: number }
  options?: { mode?: string; maxNextItems?: number }
}

export interface ForkAdviceSampleCombat {
  me: Record<string, number | number[]>
  allyAverageDeaths?: number
  enemies: { championId: number | null; level: number; itemIds: number[]; kills: number }[]
}

/** 这条建议是谁算的：upstream = 原作者的线上服务，banma = 斑马本机计算。 */
export type ForkAdviceSource = 'upstream' | 'banma'
export const FORK_ADVICE_SOURCES: readonly ForkAdviceSource[] = ['upstream', 'banma']

export interface ForkAdviceSample {
  sampleId: string
  source: ForkAdviceSource
  /** 只在 banma 上出现：线上因为什么改用了本机（quota_exceeded、request_timeout 等）。 */
  fallback?: string
  capturedAt: number
  locale: string
  request: ForkAdviceSampleRequest
  combat?: ForkAdviceSampleCombat
  response: Record<string, unknown>
}

/** 本机待传文件里的一条：多一个只留在本机的对局 ID。 */
export interface PendingForkAdviceSample extends ForkAdviceSample {
  gameId?: number
}

/** 实际上传的一条。 */
export interface ForkAdviceUpload extends ForkAdviceSample {
  gameHash?: string
}

export interface ForkAdviceDrainResult {
  status: 'disabled' | 'idle' | 'uploaded' | 'failed'
  uploaded: number
  remaining: number
  error?: string
}

const ids = (values: unknown, limit: number): number[] =>
  (Array.isArray(values) ? values : [])
    .map(Number)
    .filter((id) => Number.isSafeInteger(id) && id > 0)
    .slice(0, limit)

const finite = (value: unknown, min: number, max: number): number | undefined => {
  const number = Number(value)
  return value != null && value !== '' && Number.isFinite(number) && number >= min && number <= max ? number : undefined
}

const label = (value: unknown): string | undefined =>
  typeof value === 'string' && /^[a-z_-]{1,24}$/i.test(value) ? value : undefined

const compact = <T extends Record<string, unknown>>(value: T): T =>
  Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T

/**
 * 通用 JSON 清洗：只留数字、字符串、布尔、null、数组、对象，限制深度和长度，去掉没用的地址字段。
 * 上游输出的结构可能变，这里不逐字段列白名单，而是限制形状。收集端有一份相同规则。
 */
export function sanitizeAdviceJson(value: unknown, depth = 0): unknown {
  if (value === null || typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value === 'string') return value.slice(0, MAX_JSON_STRING)
  if (depth >= MAX_JSON_DEPTH || typeof value !== 'object') return undefined
  if (Array.isArray(value)) {
    return value.slice(0, MAX_JSON_ARRAY)
      .map((entry) => sanitizeAdviceJson(entry, depth + 1))
      .filter((entry) => entry !== undefined)
  }
  const result: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value as Record<string, unknown>).slice(0, MAX_JSON_KEYS)) {
    if (!JSON_KEY_PATTERN.test(key) || DROPPED_JSON_KEYS.has(key)) continue
    const clean = sanitizeAdviceJson(entry, depth + 1)
    if (clean !== undefined) result[key] = clean
  }
  return result
}

function buildRequest(input: LiveAdvisorRequestInput): ForkAdviceSampleRequest | null {
  const myChampion = Number(input?.myChampion)
  if (!Number.isSafeInteger(myChampion) || myChampion <= 0) return null
  const gameState = input.gameState ? compact({
    gameTimeSeconds: finite(input.gameState.gameTimeSeconds, 0, 7200),
    phase: label(input.gameState.phase),
    advantage: label(input.gameState.advantage),
    killsDiff: finite(input.gameState.killsDiff, -500, 500),
  }) : undefined
  const options = input.options ? compact({
    mode: label(input.options.mode),
    maxNextItems: finite(input.options.maxNextItems, 0, 10),
  }) : undefined
  return compact({
    myChampion,
    allyChampions: ids(input.allyChampions, 5),
    enemyChampions: ids(input.enemyChampions, 5),
    myAugments: ids(input.myAugments, 8),
    candidateAugments: ids(input.candidateAugments, 4),
    myItems: ids(input.myItems, 8),
    enemyKeyItems: ids(input.enemyKeyItems, 40),
    gold: finite(input.gold, 0, 1_000_000),
    gameState,
    options,
  })
}

function buildCombat(combat: LiveAdvisorCombatSnapshot | undefined): ForkAdviceSampleCombat | undefined {
  if (!combat?.me || !Array.isArray(combat.enemies)) return undefined
  const me = compact({
    level: finite(combat.me.level, 0, 30),
    itemIds: ids(combat.me.itemIds, 8),
    armor: finite(combat.me.armor, -1000, 10_000),
    magicResist: finite(combat.me.magicResist, -1000, 10_000),
    maxHealth: finite(combat.me.maxHealth, 0, 1_000_000),
    attackDamage: finite(combat.me.attackDamage, 0, 100_000),
    abilityPower: finite(combat.me.abilityPower, 0, 100_000),
    deaths: finite(combat.me.deaths, 0, 200),
  }) as Record<string, number | number[]>
  return compact({
    me,
    allyAverageDeaths: finite(combat.allyAverageDeaths, 0, 200),
    enemies: combat.enemies.slice(0, 5).map((enemy) => ({
      championId: Number.isSafeInteger(enemy?.championId) && Number(enemy.championId) > 0 ? Number(enemy.championId) : null,
      level: finite(enemy?.level, 0, 30) ?? 0,
      itemIds: ids(enemy?.itemIds, 8),
      kills: finite(enemy?.kills, 0, 200) ?? 0,
    })),
  })
}

/** 把一次线上分析的输入和输出整理成一条样本；输入不合法或输出太大时返回 null。 */
export function buildForkAdviceSample(input: {
  source: ForkAdviceSource
  fallback?: string
  requestBody: LiveAdvisorRequestInput
  combat?: LiveAdvisorCombatSnapshot
  response: unknown
  locale: string
  capturedAt: number
  gameId?: number | null
}): PendingForkAdviceSample | null {
  if (!FORK_ADVICE_SOURCES.includes(input.source)) return null
  const request = buildRequest(input.requestBody)
  const response = sanitizeAdviceJson(input.response)
  if (!request || !response || typeof response !== 'object' || Array.isArray(response)) return null
  const body = response as Record<string, unknown>
  // 没有任何建议内容的回包没有记录价值。
  if (!body.augmentRecommendation && !body.itemRecommendation) return null
  const combat = buildCombat(input.combat)
  const sample: PendingForkAdviceSample = {
    sampleId: randomBytes(16).toString('hex'),
    source: input.source,
    ...(input.source === 'banma' && typeof input.fallback === 'string' && /^[a-z_]{1,40}$/.test(input.fallback)
      ? { fallback: input.fallback } : {}),
    capturedAt: Number.isFinite(input.capturedAt) ? Math.floor(input.capturedAt) : Date.now(),
    locale: /^[A-Za-z-]{2,12}$/.test(input.locale) ? input.locale : 'zh-CN',
    request,
    ...(combat ? { combat } : {}),
    response: body,
    ...(Number.isSafeInteger(input.gameId) && Number(input.gameId) > 0 ? { gameId: Number(input.gameId) } : {}),
  }
  return Buffer.byteLength(JSON.stringify(sample), 'utf8') <= FORK_ADVICE_MAX_SAMPLE_BYTES ? sample : null
}

// 同一进程里记录（对局中）和上传（回大厅后）共用一个文件，读改写串行执行。
let fileQueue: Promise<unknown> = Promise.resolve()
function withFile<T>(task: () => Promise<T>): Promise<T> {
  const run = fileQueue.then(task, task)
  fileQueue = run.catch(() => undefined)
  return run
}

async function readPending(filePath: string): Promise<PendingForkAdviceSample[]> {
  try {
    const parsed = JSON.parse(await fs.readFile(filePath, 'utf8')) as { samples?: unknown }
    return (Array.isArray(parsed.samples) ? parsed.samples : [])
      .filter((sample): sample is PendingForkAdviceSample => Boolean(sample) && typeof sample === 'object'
        && typeof (sample as PendingForkAdviceSample).sampleId === 'string')
  } catch {
    return []
  }
}

async function writePending(filePath: string, samples: PendingForkAdviceSample[]): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  const temporary = `${filePath}.${process.pid}.tmp`
  await fs.writeFile(temporary, JSON.stringify({ version: 1, samples }), 'utf8')
  await fs.rename(temporary, filePath)
}

/** 超过上限时先丢最旧的本机计算样本（能随时重算），原作者的样本尽量留着。 */
function capPending(samples: PendingForkAdviceSample[]): PendingForkAdviceSample[] {
  let excess = samples.length - MAX_PENDING_SAMPLES
  if (excess <= 0) return samples
  return samples
    .filter((sample) => {
      if (excess <= 0 || sample.source === 'upstream') return true
      excess -= 1
      return false
    })
    .slice(-MAX_PENDING_SAMPLES)
}

/** 追加一条到本机待传文件。 */
export function appendForkAdviceSample(filePath: string, sample: PendingForkAdviceSample): Promise<number> {
  return withFile(async () => {
    const samples = capPending([...await readPending(filePath), sample])
    await writePending(filePath, samples)
    return samples.length
  })
}

export const forkGameHash = (platformId: string, gameId: number): string =>
  createHash('sha256').update(`${platformId.toUpperCase()}:${gameId}`).digest('hex')

/**
 * 上传本机攒的样本。对局哈希靠本机战绩里同一个对局 ID 的平台来算（和战绩上传的哈希一致）；
 * 这局战绩还没同步下来时先留着，超过一天仍没有就不带哈希上传。
 */
export async function drainForkAdviceSamples(options: {
  enabled: boolean
  origin: string
  filePath: string
  games: { gameId: number; platformId: string }[]
  clientVersion: string
  fetchImpl?: typeof fetch
  now?: number
}): Promise<ForkAdviceDrainResult> {
  const origin = normalizeCollectorOrigin(options.origin)
  if (!options.enabled || !origin) return { status: 'disabled', uploaded: 0, remaining: 0 }
  const pending = await withFile(() => readPending(options.filePath))
  if (!pending.length) return { status: 'idle', uploaded: 0, remaining: 0 }

  const now = options.now ?? Date.now()
  const platforms = new Map(options.games.map((game) => [Number(game.gameId), String(game.platformId ?? '')]))
  const ready: ForkAdviceUpload[] = []
  for (const { gameId, ...sample } of pending) {
    const platform = gameId ? platforms.get(gameId) : undefined
    if (gameId && platform && /^[A-Za-z0-9-]{2,24}$/.test(platform)) ready.push({ ...sample, gameHash: forkGameHash(platform, gameId) })
    else if (!gameId || now - sample.capturedAt >= GAME_HASH_WAIT_MS) ready.push(sample)
  }
  if (!ready.length) return { status: 'idle', uploaded: 0, remaining: pending.length }

  const send = options.fetchImpl ?? fetch
  const finished = new Set<string>()
  let error: string | undefined
  for (let index = 0; index < ready.length; index += BATCH_SIZE) {
    const batch = ready.slice(index, index + BATCH_SIZE)
    try {
      const response = await send(`${origin}/v1/advice`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ schema: 1, clientVersion: options.clientVersion, samples: batch }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
      if (!response.ok) {
        error = `HTTP ${response.status}`
        break
      }
      const result = await response.json() as { accepted?: unknown; rejected?: unknown }
      const sent = new Set(batch.map((sample) => sample.sampleId))
      // accepted = 已入库；rejected = 服务器说格式不对，重传也没用。两种都不用再传。
      const confirmed = [result.accepted, result.rejected]
        .flatMap((list) => (Array.isArray(list) ? list : []))
        .filter((id): id is string => typeof id === 'string' && sent.has(id))
      if (!confirmed.length) {
        error = 'empty acknowledgement'
        break
      }
      confirmed.forEach((id) => finished.add(id))
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause)
      break
    }
  }

  // 上传期间可能又记了新的，重新读一次再删掉已确认的。
  const remaining = finished.size
    ? await withFile(async () => {
        const left = (await readPending(options.filePath)).filter((sample) => !finished.has(sample.sampleId))
        await writePending(options.filePath, left)
        return left.length
      })
    : pending.length
  return {
    status: error && finished.size === 0 ? 'failed' : 'uploaded',
    uploaded: finished.size,
    remaining,
    ...(error ? { error } : {}),
  }
}

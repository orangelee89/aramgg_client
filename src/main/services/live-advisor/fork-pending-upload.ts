/**
 * fork：「对局中记到本机文件 → 回大厅后传到 fork 自己的收集端」这一套的公共部分，
 * 实时决策样本（fork-advice-samples.ts）和海克斯选择记录（fork-augment-offers.ts）共用。
 *
 * - 对局只带和战绩上传相同的对局哈希（平台 + 对局 ID 的 SHA-256）；对局 ID 原文只留在本机的待传文件里，不上传。
 * - 这局战绩还没同步到本机时先留着，超过一天仍没有就不带哈希上传。
 * - 不依赖 Electron。
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { normalizeCollectorOrigin } from '../match-history/fork-collector.ts'

const BATCH_SIZE = 10
const REQUEST_TIMEOUT_MS = 10_000
/** 这局的战绩还没同步到本机时最多等多久；过了就不带对局哈希直接传。 */
const GAME_HASH_WAIT_MS = 24 * 60 * 60 * 1000

/** 本机待传文件里的一条：gameId 只留在本机。 */
export interface ForkPendingRecord {
  capturedAt: number
  gameId?: number
}

export interface ForkPendingGame {
  gameId: number
  platformId: string
}

export interface ForkPendingDrainResult {
  status: 'disabled' | 'idle' | 'uploaded' | 'failed'
  uploaded: number
  remaining: number
  error?: string
}

export interface ForkPendingDrainOptions<G extends ForkPendingGame = ForkPendingGame> {
  enabled: boolean
  origin: string
  filePath: string
  games: G[]
  clientVersion: string
  fetchImpl?: typeof fetch
  now?: number
}

export const forkGameHash = (platformId: string, gameId: number): string =>
  createHash('sha256').update(`${platformId.toUpperCase()}:${gameId}`).digest('hex')

export function createForkPendingQueue<T extends ForkPendingRecord, G extends ForkPendingGame = ForkPendingGame>(config: {
  /** 待传文件里和请求体里装这批记录的字段名。 */
  listKey: string
  /** 每条记录的唯一编号字段名。 */
  idKey: keyof T & string
  /** 收集端路径，如 /v1/advice。 */
  endpoint: string
  /** 本机攒太多时怎么丢。 */
  cap: (records: T[]) => T[]
  /** 这局战绩已同步到本机时，上传前用它补充内容（可选）。 */
  enrich?: (record: T, game: G) => T
}) {
  // 同一进程里记录（对局中）和上传（回大厅后）共用一个文件，读改写串行执行。
  let fileQueue: Promise<unknown> = Promise.resolve()
  function withFile<R>(task: () => Promise<R>): Promise<R> {
    const run = fileQueue.then(task, task)
    fileQueue = run.catch(() => undefined)
    return run
  }

  const idOf = (record: unknown): string => String((record as Record<string, unknown>)[config.idKey])
  /** 对局 ID 原文不上传。 */
  const withoutGameId = (record: T): Record<string, unknown> => {
    const copy = { ...(record as unknown as Record<string, unknown>) }
    delete copy.gameId
    return copy
  }

  async function read(filePath: string): Promise<T[]> {
    try {
      const parsed = JSON.parse(await fs.readFile(filePath, 'utf8')) as Record<string, unknown>
      const list = parsed?.[config.listKey]
      return (Array.isArray(list) ? list : [])
        .filter((record): record is T => Boolean(record) && typeof record === 'object'
          && typeof (record as Record<string, unknown>)[config.idKey] === 'string')
    } catch {
      return []
    }
  }

  async function write(filePath: string, records: T[]): Promise<void> {
    await fs.mkdir(path.dirname(filePath), { recursive: true })
    const temporary = `${filePath}.${process.pid}.tmp`
    await fs.writeFile(temporary, JSON.stringify({ version: 1, [config.listKey]: records }), 'utf8')
    await fs.rename(temporary, filePath)
  }

  /** 追加一条到本机待传文件，返回现在攒了多少条。 */
  function append(filePath: string, record: T): Promise<number> {
    return withFile(async () => {
      const records = config.cap([...await read(filePath), record])
      await write(filePath, records)
      return records.length
    })
  }

  /** 上传本机攒的记录；成功或被收集端判定格式不对的从本机删掉，其余留着下次再传。 */
  async function drain(options: ForkPendingDrainOptions<G>): Promise<ForkPendingDrainResult> {
    const origin = normalizeCollectorOrigin(options.origin)
    if (!options.enabled || !origin) return { status: 'disabled', uploaded: 0, remaining: 0 }
    const pending = await withFile(() => read(options.filePath))
    if (!pending.length) return { status: 'idle', uploaded: 0, remaining: 0 }

    const now = options.now ?? Date.now()
    const games = new Map(options.games.map((game) => [Number(game.gameId), game]))
    const ready: Record<string, unknown>[] = []
    for (const record of pending) {
      const game = record.gameId ? games.get(record.gameId) : undefined
      const platform = String(game?.platformId ?? '')
      if (record.gameId && game && /^[A-Za-z0-9-]{2,24}$/.test(platform)) {
        ready.push({
          ...withoutGameId(config.enrich ? config.enrich(record, game) : record),
          gameHash: forkGameHash(platform, record.gameId),
        })
      } else if (!record.gameId || now - record.capturedAt >= GAME_HASH_WAIT_MS) {
        ready.push(withoutGameId(record))
      }
    }
    if (!ready.length) return { status: 'idle', uploaded: 0, remaining: pending.length }

    const send = options.fetchImpl ?? fetch
    const finished = new Set<string>()
    let error: string | undefined
    for (let index = 0; index < ready.length; index += BATCH_SIZE) {
      const batch = ready.slice(index, index + BATCH_SIZE)
      try {
        const response = await send(`${origin}${config.endpoint}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ schema: 1, clientVersion: options.clientVersion, [config.listKey]: batch }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        })
        if (!response.ok) {
          error = `HTTP ${response.status}`
          break
        }
        const result = await response.json() as { accepted?: unknown; rejected?: unknown }
        const sent = new Set(batch.map(idOf))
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
          const left = (await read(options.filePath)).filter((record) => !finished.has(idOf(record)))
          await write(options.filePath, left)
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

  return { append, drain }
}

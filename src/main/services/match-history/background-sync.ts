import { app } from 'electron'
import logger from '../../modules/logger.ts'
import { getLCUServiceInstance } from '../lcu/lcu-service.ts'
import {
  BACKGROUND_SYNC_INTERVAL_MS,
  BACKGROUND_SYNC_MIN_GAP_MS,
  getBackgroundSyncCoalesceCause,
  getMatchHistoryCollectionPolicy,
} from './collection-policy.ts'
import { logMatchHistoryDev } from './dev-diagnostics.ts'
import { getLocalMatchHistoryService, setLocalMatchHistoryLocalOnly } from './local-match-history-service.ts'
import { drainMatchHistoryUploads } from './upload/uploader.ts'
import { getMatchHistoryUploadEligibility, MATCH_HISTORY_DISTRIBUTION_CHANNEL } from './upload/runtime-policy.ts'
import path from 'node:path'
import { FORK_MATCH_COLLECTOR_ORIGIN, IS_FORK_BUILD } from '../../fork-info.ts'
import { getMatchHistoryDataDir } from '../../modules/app-paths.ts'
import store from '../../modules/app-store.ts'
import { drainForkAdviceSamples, FORK_ADVICE_SAMPLES_FILE } from '../live-advisor/fork-advice-samples.ts'
import { drainForkAugmentOffers, FORK_AUGMENT_OFFERS_FILE } from '../live-advisor/fork-augment-offers.ts'
import {
  drainForkCollector, FORK_COLLECTOR_STATE_FILE, FORK_COLLECTOR_STORE_KEY, isForkCollectorDue, type ForkCollectorSchedule,
} from './fork-collector.ts'
import type { LocalMatchHistoryService } from './local-match-history-service.ts'

const BACKGROUND_SYNC_START_DELAY_MS = 15 * 1000

let backgroundSyncTimer: NodeJS.Timeout | null = null
let backgroundSyncStartTimer: NodeJS.Timeout | null = null
let backgroundSyncRequestTimer: NodeJS.Timeout | null = null
let backgroundSyncInFlight = false
let lastBackgroundSyncCompletedAt = 0
let backgroundSyncUpdatedCallback: ((updatedAt: number) => void) | null = null
let backgroundSyncClientVersion = '0.0.0'

async function loadMatchHistoryConfig() {
  try {
    const { loadDataApiConfig } = await import('../../data-loader.ts')
    return await loadDataApiConfig()
  } catch (error) {
    logger.debug('[match-history] remote collection policy unavailable; using safe defaults', {
      error: error instanceof Error ? error.message : String(error),
      sensitiveValuesLogged: false,
    })
    return null
  }
}

/**
 * fork：把本机对局上传到 fork 自己的收集端（开关在「斑马设置」，默认开）。
 * 只在打包后的 fork 构建里生效；开发环境要测时用 BANMA_COLLECTOR_ORIGIN 指到本机。
 * 失败只记日志，不影响战绩同步。
 */
// fork：上传不用每局都做——启动后第一次空闲时传一次，之后最多每小时一次（失败时十分钟后再试）。
const forkCollectorSchedule: ForkCollectorSchedule = { lastRunAt: null, lastFailed: false }

async function runForkCollector(service: LocalMatchHistoryService): Promise<void> {
  if (!IS_FORK_BUILD) return
  try {
    const origin = process.env.BANMA_COLLECTOR_ORIGIN || (app.isPackaged ? FORK_MATCH_COLLECTOR_ORIGIN : '')
    // 开关关着或没有收集端地址时不算一次；这样用户刚打开开关就能马上传。
    if (store.get(FORK_COLLECTOR_STORE_KEY) === false || !origin) return
    if (!isForkCollectorDue(forkCollectorSchedule, Date.now())) return
    forkCollectorSchedule.lastRunAt = Date.now()
    forkCollectorSchedule.lastFailed = false
    const result = await drainForkCollector({
      enabled: store.get(FORK_COLLECTOR_STORE_KEY) !== false,
      origin,
      games: await service.getStoredGames(),
      statePath: path.join(getMatchHistoryDataDir(), FORK_COLLECTOR_STATE_FILE),
      clientVersion: backgroundSyncClientVersion,
    })
    if (result.status === 'uploaded' || result.status === 'failed') {
      logger.info('[fork-collector] match upload', result)
    }
    // 线上实时决策的「输入 + 上游建议」样本，同一个开关、同一个收集端。
    const advice = await drainForkAdviceSamples({
      enabled: store.get(FORK_COLLECTOR_STORE_KEY) !== false,
      origin,
      filePath: path.join(getMatchHistoryDataDir(), FORK_ADVICE_SAMPLES_FILE),
      games: await service.getStoredGames(),
      clientVersion: backgroundSyncClientVersion,
    })
    if (advice.status === 'uploaded' || advice.status === 'failed') {
      logger.info('[fork-collector] advice sample upload', advice)
    }
    // 每一轮选海克斯给了哪几张；上传前用这局战绩里自己最终的海克斯对出选了哪张。
    const offers = await drainForkAugmentOffers({
      enabled: store.get(FORK_COLLECTOR_STORE_KEY) !== false,
      origin,
      filePath: path.join(getMatchHistoryDataDir(), FORK_AUGMENT_OFFERS_FILE),
      games: await service.getStoredGames(),
      clientVersion: backgroundSyncClientVersion,
    })
    if (offers.status === 'uploaded' || offers.status === 'failed') {
      logger.info('[fork-collector] augment offer upload', offers)
    }
    forkCollectorSchedule.lastFailed = [result, advice, offers].some((entry) => entry.status === 'failed')
  } catch (error) {
    forkCollectorSchedule.lastFailed = true
    logger.debug('[fork-collector] skipped', { error: error instanceof Error ? error.message : String(error) })
  }
}

async function runBackgroundSync(reason: string): Promise<void> {
  const now = Date.now()
  const coalesceCause = getBackgroundSyncCoalesceCause({
    inFlight: backgroundSyncInFlight,
    lastCompletedAt: lastBackgroundSyncCompletedAt,
    now,
  })
  if (coalesceCause) {
    logMatchHistoryDev('background trigger coalesced', {
      reason,
      cause: coalesceCause,
      elapsedMs: lastBackgroundSyncCompletedAt ? now - lastBackgroundSyncCompletedAt : null,
      minimumGapMs: BACKGROUND_SYNC_MIN_GAP_MS,
    })
    return
  }

  backgroundSyncInFlight = true
  const startedAt = Date.now()
  try {
    const lcuService = getLCUServiceInstance()
    const phase = await lcuService.getGameflowPhase()
    if (phase !== 'None' && phase !== 'Lobby') {
      logMatchHistoryDev('background trigger skipped for gameflow phase', { reason, phase })
      return
    }

    const service = getLocalMatchHistoryService(lcuService)
    const config = await loadMatchHistoryConfig()
    const collectionPolicy = getMatchHistoryCollectionPolicy(config)
    await service.runBackgroundBatch(collectionPolicy)
    const uploadResult = await drainMatchHistoryUploads(service, {
      clientVersion: backgroundSyncClientVersion,
      loadConfig: async () => config ?? {},
      runtime: {
        isPackaged: app.isPackaged,
        distributionChannel: MATCH_HISTORY_DISTRIBUTION_CHANNEL,
      },
    })
    await runForkCollector(service)
    const summary = await service.getLocalSummary()
    lastBackgroundSyncCompletedAt = Date.now()
    backgroundSyncUpdatedCallback?.(summary.updatedAt)
    logger.debug('[match-history] background batch completed', {
      reason,
      platformId: summary.overview.platformId,
      gameCount: summary.overview.gameCount,
      pendingUploadCount: summary.overview.pendingUploadCount,
      uploadBatches: uploadResult.batches,
      uploadedCount: uploadResult.uploaded,
      retryUploadCount: uploadResult.retried,
      rejectedUploadCount: uploadResult.rejected,
      durationMs: Date.now() - startedAt,
    })
  } catch (error) {
    logger.debug('[match-history] background batch skipped:', {
      reason,
      error: error instanceof Error ? error.message : String(error),
      durationMs: Date.now() - startedAt,
    })
  } finally {
    backgroundSyncInFlight = false
  }
}

/**
 * Runs only in None/Lobby. It stores SGP SUMMARY games locally, then drains the
 * idempotent outbox through the cf-api short-session upload protocol.
 */
export function startLocalMatchHistoryBackgroundSync(
  onUpdated?: (updatedAt: number) => void,
  clientVersion = '0.0.0',
): void {
  backgroundSyncUpdatedCallback = onUpdated ?? null
  backgroundSyncClientVersion = clientVersion
  if (backgroundSyncTimer) {
    return
  }

  // fork：不可能上传战绩的构建只保留本机账号的对局，不爬别人、不排上传队列。
  const localOnly = IS_FORK_BUILD && !getMatchHistoryUploadEligibility({
    isPackaged: app.isPackaged,
    distributionChannel: MATCH_HISTORY_DISTRIBUTION_CHANNEL,
  }).allowed
  setLocalMatchHistoryLocalOnly(localOnly)

  backgroundSyncStartTimer = setTimeout(() => {
    backgroundSyncStartTimer = null
    if (localOnly) {
      void getLocalMatchHistoryService(getLCUServiceInstance()).compactForLocalOnly()
        .then((result) => {
          if (result.removedGames > 0 || result.removedOutboxEntries > 0) {
            logger.info('[match-history] local-only compaction finished', result)
          }
        })
        .catch((error) => logger.warn('[match-history] local-only compaction failed', {
          error: error instanceof Error ? error.message : String(error),
        }))
    }
    void runBackgroundSync('startup')
  }, BACKGROUND_SYNC_START_DELAY_MS)
  backgroundSyncTimer = setInterval(() => {
    void runBackgroundSync('interval')
  }, BACKGROUND_SYNC_INTERVAL_MS)
  logger.info('[match-history] background sync scheduled', {
    intervalMs: BACKGROUND_SYNC_INTERVAL_MS,
    startDelayMs: BACKGROUND_SYNC_START_DELAY_MS,
    minimumGapMs: BACKGROUND_SYNC_MIN_GAP_MS,
  })
}

/** Queue an immediate, still phase-gated batch after returning to Lobby/None. */
export function requestLocalMatchHistoryBackgroundSync(reason: string): void {
  if (!backgroundSyncTimer || backgroundSyncRequestTimer) {
    return
  }

  backgroundSyncRequestTimer = setTimeout(() => {
    backgroundSyncRequestTimer = null
    void runBackgroundSync(reason)
  }, 0)
}

export function stopLocalMatchHistoryBackgroundSync(): void {
  if (backgroundSyncRequestTimer) {
    clearTimeout(backgroundSyncRequestTimer)
    backgroundSyncRequestTimer = null
  }
  if (backgroundSyncStartTimer) {
    clearTimeout(backgroundSyncStartTimer)
    backgroundSyncStartTimer = null
  }
  if (backgroundSyncTimer) {
    clearInterval(backgroundSyncTimer)
    backgroundSyncTimer = null
  }
  lastBackgroundSyncCompletedAt = 0
  backgroundSyncUpdatedCallback = null
  backgroundSyncClientVersion = '0.0.0'
}

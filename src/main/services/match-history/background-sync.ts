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
import { IS_FORK_BUILD } from '../../fork-info.ts'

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

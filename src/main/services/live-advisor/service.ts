import * as electron from 'electron'
import {
  LIVE_ADVISOR_SOURCE_STORE_KEY,
  normalizeLiveAdvisorSource,
  type LiveAdvisorSource,
} from '../../../shared/live-advisor-types.ts'
import type {
  LiveAdvisorAnalyzeOptions,
  LiveAdvisorAnalyzeResult,
  LiveAdvisorErrorCode,
  LiveAdvisorKeyStatusResult,
  LiveAdvisorMatchSnapshot,
  LiveAdvisorSamplePreset,
  LiveAdvisorSnapshotResult,
} from '../../../shared/live-advisor-types.ts'
import autoScreenshotService from '../../auto-screenshot-service.ts'
import { getDataLocale, loadChampionRoster } from '../../data-loader.ts'
import store from '../../modules/app-store.ts'
import { getChampionMonitorState } from '../../modules/champion-monitor-state.ts'
import logger from '../../modules/logger.ts'
import { getLCUServiceInstance } from '../lcu/lcu-service.ts'
import { mapClientLocaleToApiLocale, requestLiveMatchAdvice } from './advisor-client.ts'
import { analyzeLiveMatchWithBanma } from '../local-advisor/service.ts'
import { LiveAdvisorApiKeyStore, type SafeStorageAdapter } from './api-key-store.ts'
import { recordForkAdviceSample } from './fork-advice-recorder.ts'
import { summarizeAnalyzeResultForLog, summarizeRequestForLog, summarizeSnapshotForLog } from './diagnostics.ts'
import {
  buildFallbackMatchSnapshot,
  buildSnapshotWithDiagnostics,
  type RosterChampionEntry,
} from './live-snapshot.ts'

const DEFAULT_SAMPLE_CHAMPION_ID = 81 // Ezreal
const ADVISOR_API_ORIGIN = process.env.ARAMGG_DATA_API_ORIGIN || 'https://data.dtodo.cn'

function resolveElectronSafeStorage(): SafeStorageAdapter | null {
  try {
    return Object.prototype.hasOwnProperty.call(electron, 'safeStorage')
      ? (electron.safeStorage as SafeStorageAdapter)
      : null
  } catch {
    return null
  }
}

const keyStore = new LiveAdvisorApiKeyStore({
  store,
  safeStorage: resolveElectronSafeStorage(),
  apiOrigin: ADVISOR_API_ORIGIN,
})

function normalizePositiveInt(value: unknown): number | null {
  const num = Number(value)
  return Number.isSafeInteger(num) && num > 0 ? num : null
}

async function loadSafeRoster(): Promise<RosterChampionEntry[]> {
  try {
    const roster = await loadChampionRoster(getDataLocale())
    return Array.isArray(roster) ? (roster as RosterChampionEntry[]) : []
  } catch (error) {
    logger.warn('[live-advisor] failed to load champion roster', {
      locale: getDataLocale(),
      error: (error as Error).message,
    })
    return []
  }
}

export function getLiveAdvisorKeyStatus(): LiveAdvisorKeyStatusResult {
  const status = keyStore.getStatus()
  logger.info('[live-advisor] key status checked', {
    configured: status.configured,
    storageMode: status.storageMode,
    encryptionAvailable: status.encryptionAvailable,
    maskedKey: status.maskedKey,
    apiOrigin: status.apiOrigin,
  })
  return { success: true, data: status }
}

export function setLiveAdvisorApiKey(rawKey: unknown): LiveAdvisorKeyStatusResult {
  const saved = keyStore.saveKey(rawKey)
  if (!saved.ok) {
    const trimmed = typeof rawKey === 'string' ? rawKey.trim() : ''
    logger.warn('[live-advisor] personal API key rejected', {
      length: trimmed.length,
      hasExpectedPrefix: trimmed.startsWith('hx_live_'),
      hasWhitespace: /\s/.test(trimmed),
    })
    return {
      success: false,
      errorCode: 'invalid_api_key_format',
      error: saved.error,
      data: keyStore.getStatus(),
    }
  }
  onlineQuotaBlockedUntil = 0
  logger.info('[live-advisor] personal API key updated', {
    storageMode: saved.status.storageMode,
    encryptionAvailable: saved.status.encryptionAvailable,
    maskedKey: saved.status.maskedKey,
    apiOrigin: saved.status.apiOrigin,
  })
  return { success: true, data: saved.status }
}

export function clearLiveAdvisorApiKey(): LiveAdvisorKeyStatusResult {
  onlineQuotaBlockedUntil = 0
  const status = keyStore.clearKey()
  logger.info('[live-advisor] personal API key cleared')
  return { success: true, data: status }
}

export const hasLiveAdvisorApiKey = (): boolean => Boolean(keyStore.readPlainKey())

// fork：线上额度用完后的一段时间直接用本机计算，不再每次都去请求一遍（必然失败，还拖慢出结果）。
// 只记在内存里：换 Key、重启都会清掉。连接测试和示例对局不受影响，始终如实请求线上。
const QUOTA_BLOCK_DEFAULT_MS = 30 * 60_000
const QUOTA_BLOCK_MIN_MS = 5 * 60_000
const QUOTA_BLOCK_MAX_MS = 6 * 60 * 60_000
let onlineQuotaBlockedUntil = 0

function blockOnlineForQuota(retryAfterSeconds: number | null | undefined): void {
  const requested = retryAfterSeconds && retryAfterSeconds > 0 ? retryAfterSeconds * 1000 : QUOTA_BLOCK_DEFAULT_MS
  onlineQuotaBlockedUntil = Date.now() + Math.min(QUOTA_BLOCK_MAX_MS, Math.max(QUOTA_BLOCK_MIN_MS, requested))
}

/** 线上额度是否处于「已用完、暂时改用本机计算」的状态。 */
export const isLiveAdvisorOnlineQuotaBlocked = (): boolean => Date.now() < onlineQuotaBlockedUntil

/** fork：推荐来源。online = 上游线上服务（默认）；local = 本机计算（不耗额度）。 */
export const getLiveAdvisorSource = (): LiveAdvisorSource =>
  normalizeLiveAdvisorSource(store.get(LIVE_ADVISOR_SOURCE_STORE_KEY))

export function setLiveAdvisorSource(value: unknown): LiveAdvisorSource {
  const source = normalizeLiveAdvisorSource(value)
  store.set(LIVE_ADVISOR_SOURCE_STORE_KEY, source)
  return source
}

/**
 * fork：实时决策现在是否可用。本地计算不需要 Key；
 * 选了线上但没配 Key 时也会自动改用本地计算，所以始终可用。
 */
export const isLiveAdvisorAvailable = (): boolean => true

export async function collectLiveAdvisorSnapshot(options?: {
  fallbackChampionId?: number | null
  useSampleMatch?: boolean
  samplePreset?: LiveAdvisorSamplePreset
}, liveSample?: { status: number; data: unknown }): Promise<LiveAdvisorSnapshotResult> {
  const startedAt = Date.now()
  const locale = getDataLocale()
  const roster = await loadSafeRoster()
  const monitor = getChampionMonitorState()
  const augmentState = autoScreenshotService.getLiveAdvisorAugmentState()
  const fallbackId =
    normalizePositiveInt(options?.fallbackChampionId) ??
    normalizePositiveInt(monitor.selectedChampionId) ??
    normalizePositiveInt(monitor.lastChampionId)

  logger.info('[live-advisor] collect snapshot start', {
    locale,
    rosterCount: roster.length,
    useSampleMatch: Boolean(options?.useSampleMatch),
    monitorPhase: monitor.phase,
    selectedChampionId: monitor.selectedChampionId,
    lastChampionId: monitor.lastChampionId,
    fallbackId,
    myAugments: augmentState.myAugments,
    candidateAugments: augmentState.candidateAugments,
    augmentObservedAt: augmentState.observedAt,
  })

  if (!options?.useSampleMatch) {
    const probeStartedAt = Date.now()
    try {
      const liveClient = liveSample ?? await getLCUServiceInstance().getLiveClientAllGameData()
      const probeDurationMs = Date.now() - probeStartedAt
      if (liveClient?.status === 200 && liveClient.data) {
        const { snapshot, diagnostics } = buildSnapshotWithDiagnostics({
          allGameData: liveClient.data,
          roster,
          augmentState,
          locale,
          fallbackChampionId: fallbackId,
        })
        if (snapshot) {
          logger.info('[live-advisor] live-client snapshot collected', {
            probeDurationMs,
            totalDurationMs: Date.now() - startedAt,
            ...summarizeSnapshotForLog(snapshot, diagnostics),
          })
          return { success: true, data: snapshot }
        }
        logger.warn('[live-advisor] live-client returned 200 but snapshot could not be resolved', {
          probeDurationMs,
          diagnostics,
          fallbackId,
        })
      } else {
        logger.info('[live-advisor] live-client unavailable', {
          probeDurationMs,
          status: liveClient?.status ?? null,
          hasData: Boolean(liveClient?.data),
        })
      }
    } catch (error) {
      logger.warn('[live-advisor] live-client probe threw error', {
        probeDurationMs: Date.now() - probeStartedAt,
        error: (error as Error).message,
      })
    }
  }

  if (options?.useSampleMatch) {
    const sampleChampionId = fallbackId ?? DEFAULT_SAMPLE_CHAMPION_ID
    const snapshot = buildFallbackMatchSnapshot({
      championId: sampleChampionId,
      source: 'sample',
      roster,
      augmentState,
      locale,
      useSampleEnemies: true,
      samplePreset: options.samplePreset ?? null,
    })
    logger.info('[live-advisor] sample snapshot built', {
      samplePreset: options.samplePreset ?? 'high-heal',
      ...summarizeSnapshotForLog(snapshot),
    })
    return { success: true, data: snapshot }
  }

  if (!fallbackId) {
    logger.info('[live-advisor] snapshot empty: no active live match and no fallback champion')
    return { success: true, data: null }
  }

  const source = monitor.phase === 'ChampSelect' ? 'champ-select' : 'fallback'
  const snapshot = buildFallbackMatchSnapshot({
    championId: fallbackId,
    source,
    roster,
    augmentState,
    locale,
    useSampleEnemies: false,
  })
  logger.info('[live-advisor] fallback snapshot built', summarizeSnapshotForLog(snapshot))
  return { success: true, data: snapshot }
}

export async function analyzeLiveMatch(
  options: LiveAdvisorAnalyzeOptions = {},
  capturedSnapshot?: LiveAdvisorMatchSnapshot,
): Promise<LiveAdvisorAnalyzeResult> {
  const { phase } = getChampionMonitorState()
  const useSampleMatch = options.useSampleMatch === true
  const requiresLiveSnapshot = !useSampleMatch && (phase === 'GameStart' || phase === 'InProgress')
  logger.info('[live-advisor] analyze requested', { phase, useSampleMatch })

  const apiKey = keyStore.readPlainKey()
  // fork：选了本地计算、选了线上但没有 Key、或线上额度刚用完，都走本机引擎。
  const quotaBlocked = !useSampleMatch && Boolean(apiKey) && getLiveAdvisorSource() === 'online' && isLiveAdvisorOnlineQuotaBlocked()
  const useLocal = getLiveAdvisorSource() === 'local' || !apiKey || quotaBlocked

  const snapshot = capturedSnapshot ?? (await collectLiveAdvisorSnapshot({
    fallbackChampionId: options.fallbackChampionId,
    useSampleMatch,
    samplePreset: options.samplePreset,
  })).data ?? null
  if (requiresLiveSnapshot && snapshot?.source !== 'live-client') {
    logger.warn('[live-advisor] analyze blocked: live snapshot unavailable', { phase, source: snapshot?.source ?? null })
    return { success: false, errorCode: 'live_match_unavailable', ...(snapshot ? { snapshot } : {}) }
  }
  if (!snapshot) {
    logger.warn('[live-advisor] analyze blocked: missing champion snapshot', {
      useSampleMatch,
      fallbackChampionId: options.fallbackChampionId ?? null,
    })
    return {
      success: false,
      errorCode: 'missing_champion',
      error: 'No active match or champion selected.',
    }
  }

  const candidateOverride = Array.isArray(options.candidateAugmentsOverride)
    ? options.candidateAugmentsOverride
        .map((id) => Number(id))
        .filter((id) => Number.isSafeInteger(id) && id > 0)
        .slice(0, 4)
    : null
  const requestInput = {
    ...snapshot.request,
    ...(candidateOverride && candidateOverride.length > 0 ? { candidateAugments: candidateOverride } : {}),
  }

  // fork：用斑马自己的计算（先云端、连不上时本机公式兜底），并把结果记成「斑马」样本；
  // fallback 写明是因为上游线上服务的什么问题才改用斑马的。结果里的 engineVersion 能看出是云端还是本机算的。
  const analyzeLocally = async (fallback?: LiveAdvisorErrorCode): Promise<LiveAdvisorAnalyzeResult> => {
    const local = await analyzeLiveMatchWithBanma(snapshot, options)
    if (local.success && local.data) {
      void recordForkAdviceSample({
        snapshot,
        source: 'banma',
        ...(fallback ? { fallback } : {}),
        requestBody: {
          ...requestInput,
          options: {
            ...(options.mode ? { mode: options.mode } : {}),
            ...(options.maxNextItems != null ? { maxNextItems: options.maxNextItems } : {}),
          },
        },
        response: local.data,
      })
    }
    return local
  }

  if (useLocal || !apiKey) return analyzeLocally(quotaBlocked ? 'quota_exceeded' : undefined)

  const requestBody = {
    ...requestInput,
    options: {
      mode: options.mode ?? 'both',
      maxNextItems: options.maxNextItems ?? 4,
    },
  }

  const apiLocale = mapClientLocaleToApiLocale(snapshot.locale)
  const endpointUrl = `${ADVISOR_API_ORIGIN.replace(/\/+$/, '')}/api/v1/${apiLocale}/advise`
  logger.info('[live-advisor] analyze request start', {
    endpointUrl,
    source: snapshot.source,
    locale: snapshot.locale,
    request: summarizeRequestForLog(requestBody),
  })

  const requestStartedAt = Date.now()
  const result = await requestLiveMatchAdvice({
    apiOrigin: ADVISOR_API_ORIGIN,
    apiKey,
    locale: snapshot.locale,
    requestBody,
    snapshot,
  })
  const clientDurationMs = Date.now() - requestStartedAt
  const logPayload = summarizeAnalyzeResultForLog({ result, endpointUrl, clientDurationMs })

  if (result.success) {
    logger.info('[live-advisor] analyze succeeded', logPayload)
    // fork：把这次的输入和上游返回的建议记成「原作者」样本（回大厅后上传到 fork 自己的收集端），不等它完成。
    if (result.data) void recordForkAdviceSample({ snapshot, source: 'upstream', requestBody, response: result.data })
  } else {
    logger.warn('[live-advisor] analyze failed', logPayload)
    if (result.errorCode === 'quota_exceeded') blockOnlineForQuota(result.quota?.retryAfterSeconds)
    // fork：线上失败（额度用完、服务器超时等）时用本机计算兜底，保证局内总有结果。
    // 连接测试和示例对局不兜底：要如实告诉用户线上这边的结果（Key 不对、额度用完）。
    if (!useSampleMatch) {
      const local = await analyzeLocally(result.errorCode)
      // 把线上回的额度信息带上，界面才能显示「额度已用完」。
      if (local.success) return { ...local, ...(result.quota ? { quota: result.quota } : {}) }
    }
  }

  return result
}
